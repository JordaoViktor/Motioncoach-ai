from __future__ import annotations

import time
from collections import defaultdict

_STARTED_AT = time.time()


class MetricsRegistry:
    """In-process aggregate metrics only.

    Never label by user id, email, session id or any workout content, and never
    record pose data. Multi-worker deployments aggregate per process (documented).
    """

    def __init__(self) -> None:
        self.requests_total: dict[tuple[str, str], int] = defaultdict(int)
        self.request_duration_ms_sum: float = 0.0
        self.request_duration_ms_count: int = 0
        self.errors_total: int = 0
        self.in_flight: int = 0
        self.started_at = _STARTED_AT

    def observe(self, method: str, status: int, duration_ms: float) -> None:
        status_class = f"{status // 100}xx"
        self.requests_total[(method, status_class)] += 1
        self.request_duration_ms_sum += duration_ms
        self.request_duration_ms_count += 1
        if status >= 500:
            self.errors_total += 1

    def render_prometheus(self, outbox_backlog: dict[str, int]) -> str:
        lines: list[str] = []
        lines.append("# HELP motioncoach_requests_total Aggregate HTTP requests by method and status class.")
        lines.append("# TYPE motioncoach_requests_total counter")
        for (method, status_class), count in sorted(self.requests_total.items()):
            lines.append(f'motioncoach_requests_total{{method="{method}",status_class="{status_class}"}} {count}')
        lines.append("# HELP motioncoach_request_duration_ms Aggregated request duration (milliseconds).")
        lines.append("# TYPE motioncoach_request_duration_ms summary")
        lines.append(f"motioncoach_request_duration_ms_sum {self.request_duration_ms_sum:.3f}")
        lines.append(f"motioncoach_request_duration_ms_count {self.request_duration_ms_count}")
        lines.append("# HELP motioncoach_errors_total Aggregate 5xx responses.")
        lines.append("# TYPE motioncoach_errors_total counter")
        lines.append(f"motioncoach_errors_total {self.errors_total}")
        lines.append("# HELP motioncoach_in_flight_requests Current in-flight requests.")
        lines.append("# TYPE motioncoach_in_flight_requests gauge")
        lines.append(f"motioncoach_in_flight_requests {self.in_flight}")
        lines.append("# HELP motioncoach_uptime_seconds Process uptime in seconds.")
        lines.append("# TYPE motioncoach_uptime_seconds gauge")
        lines.append(f"motioncoach_uptime_seconds {max(0.0, time.time() - self.started_at):.1f}")
        lines.append("# HELP motioncoach_integration_outbox_backlog Integration outbox rows by state.")
        lines.append("# TYPE motioncoach_integration_outbox_backlog gauge")
        for state, count in sorted(outbox_backlog.items()):
            lines.append(f'motioncoach_integration_outbox_backlog{{state="{state}"}} {count}')
        lines.append("")
        return "\n".join(lines)

    def reset(self) -> None:
        self.requests_total.clear()
        self.request_duration_ms_sum = 0.0
        self.request_duration_ms_count = 0
        self.errors_total = 0
        self.in_flight = 0
        self.started_at = time.time()


metrics = MetricsRegistry()
