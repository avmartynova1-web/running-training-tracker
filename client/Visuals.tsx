import { useEffect, useRef, useState } from "react";
import type { Stats } from "../shared/model";

export function RunnerScene({ className = "" }: { className?: string }) {
  return (
    <img
      className={className}
      src="/assets/runner-stadium.png"
      width={1468}
      height={1071}
      alt=""
      aria-hidden="true"
      draggable={false}
      decoding="async"
    />
  );
}

export function StadiumProgress({
  stats,
  variant = "compact",
  showHeading = true,
}: {
  stats: Pick<Stats, "total" | "completed" | "completion_percent">;
  variant?: "compact" | "large";
  showHeading?: boolean;
}) {
  const path = useRef<SVGPathElement>(null);
  const percent = Math.max(0, Math.min(100, stats.completion_percent));
  const [marker, setMarker] = useState({ x: 150, y: 29 });
  useEffect(() => {
    if (!path.current) return;
    const point = path.current.getPointAtLength(
      (path.current.getTotalLength() * percent) / 100,
    );
    setMarker({ x: point.x, y: point.y });
  }, [percent]);
  const track = "M150 29H222A46 46 0 0 1 222 121H78A46 46 0 0 1 78 29H150";
  return (
    <div className={`stadium-progress stadium-progress-${variant}`}>
      {showHeading && (
        <div className="stadium-progress-title">Ваш прогресс за месяц</div>
      )}
      <div className="stadium-progress-track">
        <svg viewBox="0 0 300 150" fill="none" aria-hidden="true">
          <rect
            className="stadium-progress-lane"
            x="20"
            y="17"
            width="260"
            height="116"
            rx="58"
          />
          <rect
            className="stadium-progress-lane"
            x="44"
            y="41"
            width="212"
            height="68"
            rx="34"
          />
          <path className="stadium-progress-base" d={track} />
          <path
            ref={path}
            className="stadium-progress-path"
            d={track}
            pathLength={100}
            strokeDasharray={`${percent} 100`}
          />
          {stats.total > 0 && (
            <circle
              className="stadium-progress-runner"
              cx={marker.x}
              cy={marker.y}
              r="6"
            />
          )}
        </svg>
        <div className="stadium-progress-value">
          <strong>
            {Math.round(percent)}
            <small>%</small>
          </strong>
          <span>выполнено</span>
        </div>
      </div>
      <p className="stadium-progress-meta">
        {stats.total
          ? `${stats.completed} из ${stats.total} тренировок`
          : "Добавьте первую тренировку"}
      </p>
    </div>
  );
}
