import io
import base64
import importlib.util
import json
import logging
import os
import tempfile
import types
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest.mock import patch

import worker


def activity(**changes):
    value = {
        "activityId": 1234567890,
        "activityName": "Лёгкая пробежка",
        "activityType": {"typeKey": "running"},
        "startTimeLocal": "2026-10-06 01:15:00",
        "startTimeGMT": "2026-10-05 22:15:00",
        "distance": 5120.0,
        "duration": 2457.6,
        "averageHR": 145.6,
        "maxHR": 166,
        "averageRunningCadenceInStepsPerMinute": 168.2,
        "calories": 301.4,
    }
    value.update(changes)
    return value


class GarminConnectAuthenticationError(Exception):
    pass


class GarminConnectTooManyRequestsError(Exception):
    pass


class GarminConnectConnectionError(Exception):
    pass


class Response:
    def __init__(self, body, status=200):
        self.body, self.status_code = body, status
        self.ok = 200 <= status < 300
        self.text = "offline fixture"

    def json(self):
        if isinstance(self.body, Exception):
            raise self.body
        return self.body


class StubGarmin:
    def __init__(self, email, password, **kwargs):
        self.username, self.password = email, password
        self.mfa = kwargs["prompt_mfa"]
        self.retry_attempts = kwargs["retry_attempts"]
        self.verify_login = kwargs["verify_login"]
        self.calls = []
        self.closed = False
        self.client = types.SimpleNamespace(
            cs=types.SimpleNamespace(close=self.close, post=self.forbidden),
            _api_session=types.SimpleNamespace(request=self.api_request, close=self.close),
            connectapi=self.connectapi,
            di_token=None, di_refresh_token=None,
            jwt_web=None,
        )
        self.garmin_connect_user_settings_url = "/userprofile-service/userprofile/user-settings"
        self.rows = [activity()]
        self.need_mfa = False
        self.repeat_mfa = False
        self.login_error = None
        self.mfa_error = None
        self.token = "private-access-token"
        self.activities_error = None
        self.profile_response = Response({"displayName": "PRIVATE_ACCOUNT", "profileId": 42, "fullName": "PRIVATE_OWNER"})
        self.settings_response = Response({"userData": {"measurementSystem": "metric"}})

    def close(self):
        self.closed = True

    def login(self, *args, **kwargs):
        self.calls.append(("login", args, kwargs))
        assert "GARMINTOKENS" not in os.environ
        assert not args and not kwargs
        print("email/password/private-token must never reach protocol")
        print("private stderr token", file=__import__("sys").stderr)
        logging.critical("private log token")
        if self.login_error:
            raise self.login_error
        if self.need_mfa:
            assert self.mfa() == "654321"
            if self.mfa_error:
                raise self.mfa_error
            if self.repeat_mfa:
                self.mfa()
        self.client.di_token = self.token
        self.client.di_refresh_token = "private-refresh-token"
        self._load_profile_and_settings()

    def api_request(self, method, path, **kwargs):
        self.calls.append(("api", method, path, kwargs))
        if path == worker.SOCIAL_PROFILE_URL:
            return self.profile_response
        if path == self.garmin_connect_user_settings_url:
            return self.settings_response
        if self.activities_error:
            raise self.activities_error
        return Response(self.rows)

    def connectapi(self, path, **kwargs):
        return self.client._api_session.request("GET", path, **kwargs).json()

    def get_activities(self, start, limit, activitytype=None):
        self.calls.append(("activities", start, limit, activitytype))
        return self.connectapi("/activitylist-service/activities/search/activities", params={"start": start, "limit": limit, "activityType": activitytype})

    def logout(self):
        raise AssertionError("No logout or remote write is permitted")

    def dump(self, *_args):
        raise AssertionError("No tokens may be persisted")

    def forbidden(self, *_args, **_kwargs):
        raise AssertionError("No transport fallback is permitted")

    load = loads = dumps = dump


def exchange(commands, configure=lambda _client: None):
    input_stream = io.StringIO("".join(json.dumps(command) + "\n" for command in commands))
    output, stdout, stderr = io.StringIO(), io.StringIO(), io.StringIO()
    clients = []

    def factory(*args, **kwargs):
        client = StubGarmin(*args, **kwargs)
        configure(client)
        clients.append(client)
        return client

    with redirect_stdout(stdout), redirect_stderr(stderr):
        exit_code = worker.run_worker(input_stream, output, factory)
    return exit_code, [json.loads(line) for line in output.getvalue().splitlines()], clients, stdout.getvalue(), stderr.getvalue()


CONNECT = {"command": "connect", "email": "fixture@example.invalid", "password": "fixture-private-password"}


class ConversionTests(unittest.TestCase):
    def test_units_local_date_utc_timestamp_and_pace_use_same_duration(self):
        candidate = worker.normalize_activity(activity())
        self.assertEqual(candidate["activity_id"], "1234567890")
        self.assertEqual(candidate["date"], "2026-10-06")
        self.assertEqual(candidate["started_at"], "2026-10-05T22:15:00+00:00")
        self.assertEqual(candidate["result"], {
            "distance_km": 5.12, "duration_sec": 2458, "average_pace": "8:00",
            "avg_hr": 146, "max_hr": 166, "cadence": 168, "calories": 301, "source": "garmin",
        })
        self.assertNotIn("fully_completed", candidate["result"])

    def test_missing_metrics_are_absent_instead_of_zero(self):
        value = activity()
        for key in ("distance", "duration", "averageHR", "maxHR", "averageRunningCadenceInStepsPerMinute", "calories"):
            value.pop(key)
        candidate = worker.normalize_activity(value)
        self.assertEqual(candidate["result"], {"source": "garmin"})
        self.assertEqual(candidate["warnings"], [])

    def test_invalid_metrics_omitted_and_no_raw_value_in_warnings(self):
        candidate = worker.normalize_activity(activity(distance=-1, duration=float("nan"), averageHR="secret-email", maxHR=999,
                                                       averageRunningCadenceInStepsPerMinute=True, calories=float("inf")))
        self.assertEqual(candidate["result"], {"source": "garmin"})
        self.assertNotIn("secret-email", json.dumps(candidate))
        self.assertTrue(candidate["warnings"])
        json.dumps(candidate, allow_nan=False)

    def test_duration_precedence_and_moving_only_warning(self):
        normal = worker.normalize_activity(activity(duration=2400, elapsedDuration=2600, movingDuration=2200))
        self.assertEqual(normal["result"]["duration_sec"], 2400)
        elapsed = worker.normalize_activity(activity(duration=None, elapsedDuration=2600, movingDuration=2200))
        self.assertEqual(elapsed["result"]["duration_sec"], 2600)
        moving = worker.normalize_activity(activity(duration=None, movingDuration=2200))
        self.assertEqual(moving["result"]["duration_sec"], 2200)
        self.assertTrue(any("паузы" in notice for notice in moving["warnings"]))

    def test_no_guessed_cadence_or_inconsistent_maximum_hr(self):
        candidate = worker.normalize_activity(activity(averageRunningCadenceInStepsPerMinute=None, averageDoubleCadence=84, maxHR=120))
        self.assertNotIn("cadence", candidate["result"])
        self.assertNotIn("max_hr", candidate["result"])
        self.assertEqual(candidate["result"]["avg_hr"], 146)

    def test_running_variants_filters_invalid_ids_datetimes_and_caps_first_twenty(self):
        for kind in ("running", "trail_running", "treadmill_running", "track_running", "virtual_run"):
            self.assertIsNotNone(worker.normalize_activity(activity(activityType={"typeKey": kind})))
        for kind in ("cycling", "hiking", "walking", [], None):
            self.assertIsNone(worker.normalize_activity(activity(activityType=kind)))
        for value in (None, True, "token-private", -1, 0):
            self.assertIsNone(worker.normalize_activity(activity(activityId=value)))
        self.assertIsNone(worker.normalize_activity(activity(startTimeLocal="2026-02-30 12:00:00", startTimeGMT="invalid")))
        rows = [activity(activityId=i + 1) for i in range(30)]
        self.assertEqual(len(worker.normalize_activities(rows)), 20)
        self.assertEqual(len(worker.normalize_activities([activity(), activity()])), 1)

    def test_no_raw_routes_account_names_or_geolocation_leak(self):
        candidate = worker.normalize_activity(activity(ownerFullName="PRIVATE_OWNER", displayName="PRIVATE_ACCOUNT",
                                                      startLatitude=55.123456, startLongitude=37.123456,
                                                      route={"secret": "PRIVATE_ROUTE"}, access_token="PRIVATE_TOKEN"))
        serialized = json.dumps(candidate)
        for secret in ("PRIVATE_OWNER", "PRIVATE_ACCOUNT", "PRIVATE_ROUTE", "PRIVATE_TOKEN", "55.123456", "37.123456"):
            self.assertNotIn(secret, serialized)
        self.assertEqual(set(candidate), {"activity_id", "title", "date", "started_at", "sport", "result", "warnings"})

    def test_local_only_time_does_not_invent_timezone_and_utc_only_is_marked(self):
        local = worker.normalize_activity(activity(startTimeGMT=None))
        self.assertEqual(local["started_at"], "2026-10-06T01:15:00")
        self.assertTrue(local["warnings"])
        utc = worker.normalize_activity(activity(startTimeLocal=None))
        self.assertEqual(utc["date"], "2026-10-05")
        self.assertTrue(utc["warnings"])


class ProtocolTests(unittest.TestCase):
    def test_connect_read_disconnect_flushes_only_protocol_and_closes_memory(self):
        code, events, clients, stdout, stderr = exchange([CONNECT, {"command": "activities"}, {"command": "disconnect"}])
        self.assertEqual(code, 0)
        self.assertEqual([event["event"] for event in events], ["connected", "activities"])
        client = clients[0]
        self.assertEqual([call[0] for call in client.calls], ["login", "api", "api", "activities", "api"])
        self.assertEqual(client.calls[0], ("login", (), {}))
        self.assertEqual(client.calls[3], ("activities", 0, 20, "running"))
        self.assertEqual(client.retry_attempts, 0)
        self.assertFalse(client.verify_login)
        self.assertEqual(client.client.skip_strategies, worker.SKIP_LOGIN_STRATEGIES)
        self.assertTrue(client.closed)
        self.assertIsNone(client.password)
        self.assertIsNone(client.username)
        self.assertIsNone(client.client.di_token)
        self.assertIsNone(client.client.di_refresh_token)
        self.assertEqual(stdout + stderr, "")
        for private in (CONNECT["email"], CONNECT["password"], "private-access-token", "PRIVATE_ACCOUNT"):
            self.assertNotIn(private, json.dumps(events))

    def test_mfa_callback_uses_one_stdin_code_without_echo(self):
        code, events, clients, stdout, stderr = exchange(
            [CONNECT, {"command": "mfa", "code": "654321"}, {"command": "activities"}, {"command": "disconnect"}],
            lambda client: setattr(client, "need_mfa", True),
        )
        self.assertEqual(code, 0)
        self.assertEqual([event["event"] for event in events], ["mfa_required", "connected", "activities"])
        self.assertNotIn("654321", json.dumps(events))
        self.assertEqual(len([call for call in clients[0].calls if call[0] == "login"]), 1)
        self.assertEqual(stdout + stderr, "")

    def test_mfa_cancel_exits_without_connection_or_remote_logout(self):
        code, events, clients, _stdout, _stderr = exchange(
            [CONNECT, {"command": "disconnect"}], lambda client: setattr(client, "need_mfa", True),
        )
        self.assertEqual(code, 0)
        self.assertEqual(events, [{"event": "mfa_required"}])
        self.assertEqual(len(clients[0].calls), 1)
        self.assertTrue(clients[0].closed)

    def test_library_cannot_request_a_second_mfa_code(self):
        def configure(client):
            client.need_mfa = client.repeat_mfa = True
        code, events, clients, _stdout, _stderr = exchange(
            [CONNECT, {"command": "mfa", "code": "654321"}, {"command": "mfa", "code": "654321"}], configure,
        )
        self.assertEqual(code, 1)
        self.assertEqual([event["event"] for event in events], ["mfa_required", "error"])
        self.assertEqual(events[-1]["code"], "protocol")
        self.assertEqual(len(clients[0].calls), 1)

    def test_mfa_requires_exactly_six_ascii_digits(self):
        for code_value in (None, 123456, "12345", "1234567", "１２３４５６", "private-secret", "123 45"):
            code, events, clients, _stdout, _stderr = exchange(
                [CONNECT, {"command": "mfa", "code": code_value}], lambda client: setattr(client, "need_mfa", True),
            )
            self.assertEqual(code, 1)
            self.assertEqual([event["event"] for event in events], ["mfa_required", "error"])
            self.assertEqual(events[-1]["code"], "protocol")
            self.assertEqual(len(clients[0].calls), 1)

    def test_rate_limit_during_login_or_mfa_stops_without_followup_request(self):
        for phase in ("login", "mfa"):
            def configure(client):
                if phase == "mfa":
                    client.need_mfa = True
                    client.mfa_error = worker.TerminalAbort("rate_limited")
                else:
                    client.login_error = worker.TerminalAbort("rate_limited")
            code, events, clients, stdout, stderr = exchange(
                [CONNECT, {"command": "mfa", "code": "654321"}, {"command": "activities"}], configure,
            )
            self.assertEqual(code, 1)
            self.assertEqual(events[-1], {"event": "error", "code": "rate_limited", "message": worker.ERROR_MESSAGES["rate_limited"]})
            self.assertNotIn("connected", [event["event"] for event in events])
            self.assertEqual(len(clients[0].calls), 1)
            self.assertEqual(stdout + stderr, "")

    def test_errors_are_fixed_without_exception_credentials_or_tokens(self):
        for error, kind in ((GarminConnectAuthenticationError("SECRET_PASSWORD"), "authentication"),
                            (GarminConnectTooManyRequestsError("SECRET_TOKEN"), "rate_limited"),
                            (GarminConnectConnectionError("SECRET_EMAIL"), "connection"),
                            (RuntimeError("SECRET_RESPONSE"), "internal")):
            code, events, clients, stdout, stderr = exchange([CONNECT], lambda client: setattr(client, "login_error", error))
            self.assertEqual(code, 1)
            self.assertEqual(events, [{"event": "error", "code": kind, "message": worker.ERROR_MESSAGES[kind]}])
            self.assertNotIn("SECRET", json.dumps(events))
            self.assertEqual(len(clients[0].calls), 1)
            self.assertEqual(stdout + stderr, "")

    def test_ticket_commands_and_invalid_auth_are_rejected_without_a_client(self):
        for command in ({"command": "connect_ticket", "service_ticket": "ST-PRIVATE_TICKET"},
                        {"command": "activities"}, {"command": "connect", "email": "no-email", "password": "secret"},
                        {**CONNECT, "service_ticket": "ST-PRIVATE_TICKET"}, {**CONNECT, "password": "a" * 1025}):
            code, events, clients, _stdout, _stderr = exchange([command])
            self.assertEqual(code, 1)
            self.assertEqual(events[-1]["code"], "protocol")
            self.assertEqual(clients, [])
            self.assertNotIn("PRIVATE", json.dumps(events))

    def test_invalid_json_and_unknown_commands_never_echo_input(self):
        for commands in ([CONNECT, {"command": "secret_command"}], [CONNECT, {"command": "mfa", "code": "private-secret"}]):
            code, events, _clients, _stdout, _stderr = exchange(commands)
            self.assertEqual(code, 1)
            self.assertEqual(events[-1]["code"], "protocol")
            self.assertNotIn("secret_command", json.dumps(events))
            self.assertNotIn("private-secret", json.dumps(events))
        output = io.StringIO()
        self.assertEqual(worker.run_worker(io.StringIO('{"command":SECRET}\n'), output, StubGarmin), 1)
        self.assertNotIn("SECRET", output.getvalue())

    def test_inherited_tokenstore_removed_and_no_token_file_created(self):
        with tempfile.TemporaryDirectory() as directory, patch.dict(os.environ, {"GARMINTOKENS": directory}):
            code, _events, _clients, _stdout, _stderr = exchange([CONNECT, {"command": "disconnect"}])
            self.assertEqual(code, 0)
            self.assertNotIn("GARMINTOKENS", os.environ)
            self.assertEqual(list(Path(directory).iterdir()), [])

    def test_read_access_must_succeed_before_connected(self):
        for field in ("profile_response", "settings_response"):
            for status, kind in ((401, "authentication"), (403, "connection"), (427, "rate_limited"), (429, "rate_limited"), (503, "connection")):
                code, events, clients, _stdout, _stderr = exchange([CONNECT], lambda client: setattr(client, field, Response({"secret": "PRIVATE_PROFILE"}, status)))
                self.assertEqual(code, 1)
                self.assertEqual(events, [{"event": "error", "code": kind, "message": worker.ERROR_MESSAGES[kind]}])
                self.assertTrue(clients[0].closed)
                self.assertIsNone(clients[0].client.di_token)

    def test_malformed_initialization_never_retries(self):
        for field, response in (("profile_response", Response(None)), ("settings_response", Response({"userData": "PRIVATE_SETTINGS"}))):
            code, events, clients, _stdout, _stderr = exchange([CONNECT], lambda client: setattr(client, field, response))
            self.assertEqual(code, 1)
            self.assertEqual(events[-1]["code"], "connection")
            self.assertEqual(len(clients[0].calls), 2 if field == "profile_response" else 3)
            self.assertNotIn("PRIVATE", json.dumps(events))

    def test_activity_failure_is_sanitized_and_exits_without_retry(self):
        code, events, clients, _stdout, _stderr = exchange(
            [CONNECT, {"command": "activities"}, {"command": "activities"}],
            lambda client: setattr(client, "activities_error", GarminConnectConnectionError("PRIVATE_RAW_RESPONSE")),
        )
        self.assertEqual(code, 1)
        self.assertEqual(events[-1]["code"], "connection")
        self.assertNotIn("PRIVATE_RAW_RESPONSE", json.dumps(events))
        self.assertEqual([call[0] for call in clients[0].calls].count("activities"), 1)

    def test_expiry_and_refresh_require_reconnect_without_any_request(self):
        payload = base64.urlsafe_b64encode(json.dumps({"exp": 1100}).encode()).decode().rstrip("=")
        token = "header." + payload + ".signature"
        with patch.object(worker.time, "time", side_effect=[1000, 1000, 1000, 1100]):
            code, events, clients, _stdout, _stderr = exchange(
                [CONNECT, {"command": "activities"}], lambda client: setattr(client, "token", token),
            )
        self.assertEqual(code, 1)
        self.assertEqual([event["event"] for event in events], ["connected", "error"])
        self.assertEqual(events[-1]["code"], "authentication")
        self.assertEqual(len(clients[0].calls), 3)
        with self.assertRaises(worker.TerminalAbort) as aborted:
            clients[0].client._refresh_session()
        self.assertEqual(aborted.exception.code, "authentication")


class TransportGuardTests(unittest.TestCase):
    def test_http_rejections_abort_broad_library_exception_handlers(self):
        for status, kind in ((401, "authentication"), (403, "connection"), (427, "rate_limited"), (429, "rate_limited"), (500, "connection")):
            caught_by_library = False
            with self.assertRaises(worker.TerminalAbort) as aborted:
                try:
                    worker._guard_response(Response({"secret": "PRIVATE_RESPONSE"}, status), "https://sso.garmin.com/mobile/api/login")
                except Exception:
                    caught_by_library = True
            self.assertFalse(caught_by_library)
            self.assertEqual(aborted.exception.code, kind)
            self.assertEqual(str(aborted.exception), "")

    def test_mfa_json_rate_limit_or_bad_code_never_allows_an_alternate_endpoint(self):
        for body, kind in (({"error": {"status-code": "429"}}, "rate_limited"),
                           ({"error": {"status-code": 427}}, "rate_limited"),
                           ({"responseStatus": {"type": "INVALID_MFA_CODE"}}, "authentication")):
            with self.assertRaises(worker.TerminalAbort) as aborted:
                worker._guard_response(Response(body), "https://sso.garmin.com/mobile/api/mfa/verifyCode")
            self.assertEqual(aborted.exception.code, kind)

    def test_malformed_json_or_di_token_stops_client_id_fallback(self):
        for body, kind in ((ValueError("PRIVATE_JSON"), "connection"), ({}, "authentication"),
                           ({"access_token": "PRIVATE TOKEN"}, "authentication"),
                           ({"access_token": "PRIVATE_TOKEN", "expires_in": 0}, "authentication")):
            with self.assertRaises(worker.TerminalAbort) as aborted:
                worker._guard_response(Response(body), "https://diauth.garmin.com/di-oauth2-service/oauth/token")
            self.assertEqual(aborted.exception.code, kind)

    def test_request_budget_applies_across_alternate_auth_paths(self):
        worker.AUTH_REQUEST_COUNTS.clear()
        worker._check_request_budget("POST", "https://sso.garmin.com/mobile/api/mfa/verifyCode")
        with self.assertRaises(worker.TerminalAbort):
            worker._check_request_budget("POST", "https://sso.garmin.com/portal/api/mfa/verifyCode")
        worker._check_request_budget("POST", "https://diauth.garmin.com/di-oauth2-service/oauth/token")
        with self.assertRaises(worker.TerminalAbort):
            worker._check_request_budget("POST", "https://diauth.garmin.com/di-oauth2-service/oauth/token")
        worker.AUTH_REQUEST_COUNTS.clear()


@unittest.skipUnless(importlib.util.find_spec("garminconnect"), "Optional installed-library offline contract check")
class InstalledAPIContractTests(unittest.TestCase):
    def test_native_login_mfa_reads_use_plain_requests_once_without_real_requests(self):
        import requests
        from curl_cffi import requests as curl_requests
        calls = []
        def offline_request(session, method, url, **kwargs):
            calls.append((method, url, kwargs["timeout"]))
            if url.endswith("/mobile/api/login"):
                return Response({"responseStatus": {"type": "MFA_REQUIRED"}, "customerMfaInfo": {"mfaLastMethodUsed": "email"}})
            if url.endswith("/mobile/api/mfa/verifyCode"):
                self.assertEqual(kwargs["json"]["mfaVerificationCode"], "654321")
                return Response({"responseStatus": {"type": "SUCCESSFUL"}, "serviceTicketId": "ST-offline-fixture"})
            if url.endswith("/di-oauth2-service/oauth/token"):
                return Response({"access_token": "private-access-token", "refresh_token": "private-refresh-token", "expires_in": 3600})
            if url.endswith("/socialProfile"):
                return Response({"displayName": "PRIVATE_ACCOUNT", "profileId": 42})
            if url.endswith("/user-settings"):
                return Response({"userData": {"measurementSystem": "metric"}})
            if "/activitylist-service/" in url:
                return Response([activity()])
            raise AssertionError("Unexpected request in offline fixture")
        def forbidden(*args, **kwargs):
            raise AssertionError("No CFFI/rotation/token files allowed")
        def factory(*args, **kwargs):
            client = worker.default_factory(*args, **kwargs)
            client.client.dump = client.client.load = client.client.loads = client.client.dumps = forbidden
            return client
        stdin = io.StringIO("".join(json.dumps(command) + "\n" for command in (
            CONNECT, {"command": "mfa", "code": "654321"}, {"command": "activities"}, {"command": "disconnect"},
        )))
        output, stdout, stderr = io.StringIO(), io.StringIO(), io.StringIO()
        with patch.object(requests.sessions.Session, "request", offline_request), patch.object(curl_requests.Session, "request", forbidden), redirect_stdout(stdout), redirect_stderr(stderr):
            code = worker.run_worker(stdin, output, factory)
        self.assertEqual(code, 0)
        events = [json.loads(line) for line in output.getvalue().splitlines()]
        self.assertEqual([event["event"] for event in events], ["mfa_required", "connected", "activities"])
        self.assertEqual(len(calls), 6)
        self.assertEqual([call[0] for call in calls], ["POST", "POST", "POST", "GET", "GET", "GET"])
        self.assertTrue(all(call[2] == (10, 20) for call in calls))
        self.assertEqual(worker.AUTH_REQUEST_COUNTS, {"login": 1, "mfa": 1, "exchange": 1})
        self.assertEqual(stdout.getvalue() + stderr.getvalue(), "")
        for private in ("654321", "ST-offline-fixture", CONNECT["email"], CONNECT["password"], "private-access-token", "private-refresh-token", "PRIVATE_ACCOUNT"):
            self.assertNotIn(private, output.getvalue())

    def test_real_native_login_stops_at_first_block_or_network_error(self):
        import requests
        from curl_cffi import requests as curl_requests
        for outcome, kind in ((Response({}, 403), "connection"), (Response({}, 427), "rate_limited"),
                              (Response({}, 429), "rate_limited"), (RuntimeError("PRIVATE_NETWORK_ERROR"), "connection")):
            calls = []
            def offline_request(*args, **kwargs):
                calls.append(1)
                if isinstance(outcome, Exception):
                    raise outcome
                return outcome
            def forbidden(*args, **kwargs):
                raise AssertionError("No alternate fingerprint/strategy allowed")
            stdin = io.StringIO(json.dumps(CONNECT) + "\n")
            output = io.StringIO()
            with patch.object(requests.sessions.Session, "request", offline_request), patch.object(curl_requests.Session, "request", forbidden):
                code = worker.run_worker(stdin, output)
            self.assertEqual(code, 1)
            self.assertEqual(len(calls), 1)
            self.assertEqual(json.loads(output.getvalue()), {"event": "error", "code": kind, "message": worker.ERROR_MESSAGES[kind]})
            self.assertNotIn("PRIVATE_NETWORK_ERROR", output.getvalue())


if __name__ == "__main__":
    unittest.main()
