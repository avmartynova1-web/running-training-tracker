"""Memory-only Garmin reader. Credentials arrive only through the NDJSON stdin pipe."""
from __future__ import annotations

import contextlib
import base64
import json
import logging
import math
import os
import re
import sys
import time
import warnings
from datetime import datetime, timezone
from typing import Any, Callable, TextIO
from urllib.parse import urlsplit

os.environ.pop("GARMINTOKENS", None)
sys.dont_write_bytecode = True
MAX_LINE = 16_384
REQUEST_TIMEOUT = 20
SOCIAL_PROFILE_URL = "/userprofile-service/socialProfile"
SKIP_LOGIN_STRATEGIES = {"mobile+cffi", "widget+cffi", "portal+cffi", "portal+requests"}
AUTH_REQUEST_COUNTS: dict[str, int] = {}
RUNNING_TYPES = {
    "running", "street_running", "trail_running", "treadmill_running",
    "indoor_running", "track_running", "ultra_run", "ultra_running",
    "virtual_run", "virtual_running", "obstacle_run", "obstacle_running",
}
ERROR_MESSAGES = {
    "authentication": "Garmin не подтвердил вход. Проверьте данные и код подтверждения.",
    "rate_limited": "Garmin временно ограничил запросы. Попробуйте позже.",
    "connection": "Не удалось связаться с Garmin. Проверьте подключение и повторите позже.",
    "internal": "Ошибка локального коннектора Garmin.",
    "protocol": "Некорректная команда локального теста Garmin.",
}


class Disconnected(BaseException):
    """Escape the library's broad Exception handlers on cancellation or EOF."""


class ProtocolError(BaseException):
    pass


class UpstreamResponseError(Exception):
    pass


class TerminalAbort(BaseException):
    """Stop library fallback/retry handlers without carrying upstream error text."""
    def __init__(self, code: str):
        super().__init__()
        self.code = code


class DiscardOutput:
    def write(self, value: str) -> int:
        return len(value)

    def flush(self) -> None:
        pass


@contextlib.contextmanager
def quiet_library():
    previous_disable = logging.root.manager.disable
    logging.disable(sys.maxsize)
    try:
        with warnings.catch_warnings(), contextlib.redirect_stdout(DiscardOutput()), contextlib.redirect_stderr(DiscardOutput()):
            warnings.simplefilter("ignore")
            yield
    finally:
        logging.disable(previous_disable)


def emit(output: TextIO, event: dict[str, Any]) -> None:
    output.write(json.dumps(event, ensure_ascii=False, allow_nan=False, separators=(",", ":")) + "\n")
    output.flush()


def read_command(input_stream: TextIO) -> dict[str, Any]:
    line = input_stream.readline(MAX_LINE + 1)
    if not line:
        raise Disconnected()
    if len(line) > MAX_LINE or not line.endswith("\n"):
        raise ProtocolError()
    try:
        command = json.loads(line, parse_constant=lambda _value: (_ for _ in ()).throw(ValueError()))
    except (ValueError, TypeError):
        raise ProtocolError() from None
    if not isinstance(command, dict) or not isinstance(command.get("command"), str):
        raise ProtocolError()
    if command["command"] == "disconnect":
        command.clear()
        raise Disconnected()
    return command


def _number(value: Any, minimum: float, maximum: float) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    try:
        value = float(value)
    except (ValueError, OverflowError):
        return None
    return value if math.isfinite(value) and minimum <= value <= maximum else None


def _rounded(value: float) -> int:
    return math.floor(value + 0.5)


def _datetime(value: Any) -> datetime | None:
    if not isinstance(value, str) or len(value) > 40 or not re.match(r"^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}", value):
        return None
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00"))
    except (ValueError, OverflowError):
        return None


def normalize_activity(raw: Any) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    kind = raw.get("activityType", raw.get("activityTypeDTO", {}))
    kind = kind.get("typeKey") if isinstance(kind, dict) else kind
    if not isinstance(kind, str) or kind not in RUNNING_TYPES:
        return None
    activity_id = raw.get("activityId")
    if isinstance(activity_id, bool) or not isinstance(activity_id, (int, str)):
        return None
    activity_id = str(activity_id)
    if not re.fullmatch(r"[0-9]{1,20}", activity_id) or int(activity_id) <= 0:
        return None
    local = _datetime(raw.get("startTimeLocal"))
    utc = _datetime(raw.get("startTimeGMT"))
    if local is None and utc is None:
        return None
    notices: list[str] = []
    if utc is not None:
        try:
            started_at = (utc.replace(tzinfo=timezone.utc) if utc.tzinfo is None else utc.astimezone(timezone.utc)).isoformat()
        except (ValueError, OverflowError):
            return None
    else:
        assert local is not None
        started_at = local.isoformat()
        notices.append("Garmin передал только локальное время; часовой пояс UTC не указан.")
    if local is None:
        notices.append("Дата взята из времени UTC: локальная дата Garmin отсутствует.")
    date = (local or utc).date().isoformat()  # type: ignore[union-attr]
    if date < "1000-01-01":
        return None
    title = raw.get("activityName")
    title = re.sub(r"[\x00-\x1f\x7f]", "", title).strip()[:160] if isinstance(title, str) else ""
    result: dict[str, Any] = {"source": "garmin"}
    distance = _number(raw.get("distance"), 0, 1_000_000)
    if distance is not None:
        result["distance_km"] = round(distance / 1000, 6)
    elif raw.get("distance") is not None:
        notices.append("Некорректная дистанция пропущена.")
    duration = None
    for field in ("duration", "elapsedDuration", "movingDuration"):
        duration = _number(raw.get(field), 0, 604_800)
        if duration is not None:
            result["duration_sec"] = _rounded(duration)
            if field == "movingDuration":
                notices.append("Доступно только время в движении; паузы в длительность не включены.")
            break
    if duration is None and any(raw.get(field) is not None for field in ("duration", "elapsedDuration", "movingDuration")):
        notices.append("Некорректная длительность пропущена.")
    if result.get("distance_km", 0) > 0 and result.get("duration_sec", 0) > 0:
        seconds = _rounded(result["duration_sec"] / result["distance_km"])
        if 0 < seconds <= 59_999:
            result["average_pace"] = f"{seconds // 60}:{seconds % 60:02d}"
    metrics = (
        ("averageHR", "avg_hr", 20, 250, "Средний пульс"),
        ("maxHR", "max_hr", 20, 250, "Максимальный пульс"),
        ("averageRunningCadenceInStepsPerMinute", "cadence", 1, 300, "Каденс"),
        ("calories", "calories", 0, 100_000, "Калории"),
    )
    for field, target, minimum, maximum, label in metrics:
        metric = _number(raw.get(field), minimum, maximum)
        if metric is not None:
            result[target] = _rounded(metric)
        elif raw.get(field) is not None:
            notices.append(f"{label}: некорректное значение пропущено.")
    if result.get("avg_hr", 0) > result.get("max_hr", 251):
        result.pop("max_hr", None)
        notices.append("Максимальный пульс ниже среднего: значение пропущено.")
    return {
        "activity_id": activity_id, "title": title or "Пробежка Garmin", "date": date,
        "started_at": started_at, "sport": "running", "result": result, "warnings": notices,
    }


def normalize_activities(response: Any) -> list[dict[str, Any]]:
    if not isinstance(response, list):
        raise UpstreamResponseError()
    result = []
    ids: set[str] = set()
    # Garmin's most recent twenty requested runs only, never another page/request.
    for raw in response[:20]:
        activity = normalize_activity(raw)
        if activity and activity["activity_id"] not in ids:
            result.append(activity)
            ids.add(activity["activity_id"])
    return result


def classify_error(error: Exception) -> str:
    names = {kind.__name__ for kind in type(error).__mro__}
    if "GarminConnectTooManyRequestsError" in names:
        return "rate_limited"
    if "GarminConnectAuthenticationError" in names:
        return "authentication"
    if names.intersection({"GarminConnectConnectionError", "ConnectionError", "Timeout", "ConnectTimeout", "ReadTimeout", "TimeoutError", "UpstreamResponseError"}):
        return "connection"
    try:
        status = getattr(getattr(error, "response", None), "status_code", None)
    except Exception:
        return "internal"
    return "rate_limited" if status in (427, 429) else "authentication" if status == 401 else "connection" if status in (403, 500, 502, 503, 504) else "internal"


def _check_response(response: Any) -> None:
    status = getattr(response, "status_code", None)
    if status == 401:
        raise TerminalAbort("authentication")
    if status in (427, 429):
        raise TerminalAbort("rate_limited")
    if not isinstance(status, int) or isinstance(status, bool) or not 200 <= status < 400:
        raise TerminalAbort("connection")


def _token_deadline(token: str, data: dict[str, Any], now: float) -> float | None:
    """Unverified expiry bounds local use; authenticated GETs validate access."""
    deadlines = []
    if "expires_in" in data:
        expires_in = _number(data["expires_in"], 0, 31_536_000)
        if expires_in is None or expires_in <= 0:
            raise TerminalAbort("authentication")
        deadlines.append(now + expires_in)
    parts = token.split(".")
    if len(parts) == 3:
        try:
            payload = json.loads(base64.urlsafe_b64decode(parts[1] + "=" * (-len(parts[1]) % 4)))
        except (ValueError, UnicodeError):
            payload = None
        if isinstance(payload, dict) and "exp" in payload:
            expiry = _number(payload["exp"], 0, 253_402_300_799)
            if expiry is None or expiry <= now:
                raise TerminalAbort("authentication")
            deadlines.append(expiry)
    return min(deadlines) if deadlines else None


def _guard_response(response: Any, url: str) -> Any:
    """Fail before native login/MFA/token handlers can try another endpoint."""
    _check_response(response)
    original_json = response.json

    def guarded_json(*args: Any, **kwargs: Any) -> Any:
        try:
            return original_json(*args, **kwargs)
        except Exception:
            raise TerminalAbort("connection") from None

    response.json = guarded_json
    path = urlsplit(url).path
    if path.endswith(("/api/login", "/api/mfa/verifyCode", "/di-oauth2-service/oauth/token")):
        data = guarded_json()
        if not isinstance(data, dict):
            raise TerminalAbort("connection")
        error = data.get("error")
        if isinstance(error, dict) and str(error.get("status-code")) in ("427", "429"):
            raise TerminalAbort("rate_limited")
        if path.endswith("/di-oauth2-service/oauth/token"):
            token = data.get("access_token")
            if not isinstance(token, str) or not 1 <= len(token) <= 16_384 or not re.fullmatch(r"[\x21-\x7e]+", token):
                raise TerminalAbort("authentication")
            _token_deadline(token, data, time.time())
        else:
            status = data.get("responseStatus")
            status_type = status.get("type") if isinstance(status, dict) else None
            allowed = {"SUCCESSFUL", "MFA_REQUIRED"} if path.endswith("/api/login") else {"SUCCESSFUL"}
            if status_type not in allowed:
                raise TerminalAbort("authentication")
    return response


def _check_request_budget(method: str, url: str) -> None:
    """At most one credential, MFA and DI exchange POST for this worker."""
    if method.upper() != "POST":
        return
    path = urlsplit(url).path
    stage = "login" if path.endswith("/api/login") else "mfa" if path.endswith("/api/mfa/verifyCode") else "exchange" if path.endswith("/di-oauth2-service/oauth/token") else None
    if stage is not None:
        if AUTH_REQUEST_COUNTS.get(stage, 0):
            raise TerminalAbort("connection")
        AUTH_REQUEST_COUNTS[stage] = 1


def _cap_requests() -> None:
    """Bound each request, including auth sessions created inside the library."""
    import requests
    original = requests.sessions.Session.request
    if not getattr(original, "_garmin_test_timeout", False):
        def bounded(self: Any, method: str, url: str, **kwargs: Any) -> Any:
            kwargs["timeout"] = (10, REQUEST_TIMEOUT)
            _check_request_budget(method, url)
            try:
                response = original(self, method, url, **kwargs)
            except Exception as error:
                code = classify_error(error)
                raise TerminalAbort("connection" if code == "internal" else code) from None
            return _guard_response(response, url)
        bounded._garmin_test_timeout = True  # type: ignore[attr-defined]
        requests.sessions.Session.request = bounded
    try:
        from curl_cffi import requests as curl_requests
    except ImportError:
        return
    original_curl = curl_requests.Session.request
    if not getattr(original_curl, "_garmin_test_timeout", False):
        def bounded_curl(self: Any, method: str, url: str, **kwargs: Any) -> Any:
            kwargs["timeout"] = REQUEST_TIMEOUT
            _check_request_budget(method, url)
            try:
                response = original_curl(self, method, url, **kwargs)
            except Exception as error:
                code = classify_error(error)
                raise TerminalAbort("connection" if code == "internal" else code) from None
            return _guard_response(response, url)
        bounded_curl._garmin_test_timeout = True  # type: ignore[attr-defined]
        curl_requests.Session.request = bounded_curl


def default_factory(email: str, password: str, **kwargs: Any) -> Any:
    os.environ.pop("GARMINTOKENS", None)
    AUTH_REQUEST_COUNTS.clear()
    _cap_requests()
    from garminconnect import Garmin
    return Garmin(email, password, **kwargs)


def ensure_not_expired(client: Any) -> None:
    deadline = getattr(client, "_garmin_experiment_expires_at", None)
    if deadline is not None and time.time() >= deadline:
        raise TerminalAbort("authentication")


def protect_client(client: Any) -> None:
    """One plain native login strategy; no rotation, refresh or permissive retries."""
    transport = client.client
    transport.skip_strategies = set(SKIP_LOGIN_STRATEGIES)
    # Worker performs strict read validation instead of the permissive native check.
    transport.verify_login = False
    transport._tokenstore_path = None
    # Native DI payload remains unchanged; use plain requests rather than CFFI.
    transport._http_post = lambda url, **kwargs: transport.cs.post(url, **kwargs)
    # The normal helper catches errors to attempt CAS/JWT_WEB; omit that fallback.
    transport._establish_session = lambda ticket, sess=None, service_url=None: transport._exchange_service_ticket(ticket, service_url=service_url)

    def reject_refresh() -> None:
        raise TerminalAbort("authentication")

    transport._refresh_session = reject_refresh
    transport._token_expires_soon = lambda: False
    request = transport._api_session.request

    def guarded_request(*args: Any, **kwargs: Any) -> Any:
        ensure_not_expired(client)
        api_response = request(*args, **kwargs)
        # Stop before the library can refresh/retry an auth rejection.
        _check_response(api_response)
        return api_response

    transport._api_session.request = guarded_request
    client._load_profile_and_settings = lambda: initialize_reader(client)


def initialize_reader(client: Any) -> None:
    """Exactly one profile/settings read each, before declaring connected."""
    transport = client.client
    token = transport.di_token or transport.jwt_web
    if not isinstance(token, str) or not token:
        raise TerminalAbort("authentication")
    client._garmin_experiment_expires_at = _token_deadline(token, {}, time.time())
    transport.di_refresh_token = None
    # The profile GET proves that the API tier accepts the authenticated session.
    profile = transport.connectapi(SOCIAL_PROFILE_URL)
    if not isinstance(profile, dict):
        raise TerminalAbort("connection")
    name = profile.get("displayName")
    client.display_name = name if isinstance(name, str) and name.strip() else None
    client.full_name = None
    profile_id = profile.get("profileId")
    client.profile_id = profile_id if isinstance(profile_id, int) and not isinstance(profile_id, bool) else None
    settings = transport.connectapi(client.garmin_connect_user_settings_url)
    if not isinstance(settings, dict) or not isinstance(settings.get("userData"), dict):
        raise TerminalAbort("connection")
    units = settings["userData"].get("measurementSystem")
    client.unit_system = units if isinstance(units, str) else None


def close_local(client: Any) -> None:
    if client is None:
        return
    with quiet_library():
        try:
            transport = getattr(client, "client", None)
            for attr in ("cs", "_api_session", "_mfa_session"):
                session = getattr(transport, attr, None)
                if session is not None and callable(getattr(session, "close", None)):
                    try:
                        session.close()
                    except Exception:
                        pass
            for attr in ("di_token", "di_refresh_token", "di_client_id", "jwt_web", "csrf_token", "_tokenstore_path"):
                if transport is not None and hasattr(transport, attr):
                    setattr(transport, attr, None)
            client.password = None
            client.username = None
            client.display_name = None
            client.full_name = None
            client.profile_id = None
            client.unit_system = None
            client._garmin_experiment_expires_at = None
        except Exception:
            pass
        # Never call Garmin.logout(), dump(), loads(), load(), or a remote mutation.


def run_worker(input_stream: TextIO, output: TextIO, factory: Callable[..., Any] = default_factory) -> int:
    os.environ.pop("GARMINTOKENS", None)
    client = None
    command: dict[str, Any] = {}
    email = password = None
    try:
        command = read_command(input_stream)
        if command["command"] != "connect" or set(command) != {"command", "email", "password"}:
            raise ProtocolError()
        email, password = command.get("email"), command.get("password")
        command.clear()
        if not isinstance(email, str) or not 3 <= len(email) <= 254 or "@" not in email or not isinstance(password, str) or not 1 <= len(password) <= 1024:
            raise ProtocolError()
        mfa_requested = False

        def prompt_mfa() -> str:
            nonlocal mfa_requested
            if mfa_requested:
                raise ProtocolError()
            mfa_requested = True
            emit(output, {"event": "mfa_required"})
            mfa = read_command(input_stream)
            is_mfa = mfa.get("command") == "mfa" and set(mfa) == {"command", "code"}
            code = mfa.get("code")
            mfa.clear()
            if not is_mfa or not isinstance(code, str) or not re.fullmatch(r"[0-9]{6}", code):
                raise ProtocolError()
            return code

        try:
            with quiet_library():
                client = factory(email, password, prompt_mfa=prompt_mfa, retry_attempts=0, verify_login=False)
                protect_client(client)
                os.environ.pop("GARMINTOKENS", None)
                client.login()
                client.password = None
                client.username = None
        finally:
            command.clear()
            email = password = None
        emit(output, {"event": "connected"})
        while True:
            command = read_command(input_stream)
            if command["command"] != "activities" or set(command) != {"command"}:
                raise ProtocolError()
            command.clear()
            try:
                with quiet_library():
                    ensure_not_expired(client)
                    response = client.get_activities(0, 20, activitytype="running")
                activities = normalize_activities(response)
                response = None
                emit(output, {"event": "activities", "activities": activities})
            except Exception as error:
                code = classify_error(error)
                emit(output, {"event": "error", "code": code, "message": ERROR_MESSAGES[code]})
                return 1
    except (Disconnected, KeyboardInterrupt):
        return 0
    except TerminalAbort as error:
        emit(output, {"event": "error", "code": error.code, "message": ERROR_MESSAGES[error.code]})
        return 1
    except ProtocolError:
        emit(output, {"event": "error", "code": "protocol", "message": ERROR_MESSAGES["protocol"]})
        return 1
    except Exception as error:
        code = classify_error(error)
        emit(output, {"event": "error", "code": code, "message": ERROR_MESSAGES[code]})
        return 1
    finally:
        command.clear()
        email = password = None
        close_local(client)


def main() -> int:
    for stream in (sys.stdin, sys.stdout):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="strict")
    output = sys.stdout
    with quiet_library():
        try:
            return run_worker(sys.stdin, output)
        except (BrokenPipeError, KeyboardInterrupt):
            return 0
        except BaseException:
            # Unexpected adapter/stream failures must never print tracebacks.
            try:
                emit(output, {"event": "error", "code": "internal", "message": ERROR_MESSAGES["internal"]})
            except BaseException:
                pass
            return 1


if __name__ == "__main__":
    raise SystemExit(main())
