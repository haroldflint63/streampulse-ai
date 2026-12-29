"""Traces for OpenTelemetry. Optional: set OTEL_EXPORTER_OTLP_ENDPOINT, and each request and job is
sent there. Without it, or without the packages, everything here does nothing."""

import os
from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any

_tracer: Any = None


def start(service: str, exporter: Any = None) -> bool:
    """Begins sending. Tests give an exporter that keeps the traces in memory."""
    global _tracer
    if exporter is None and not os.environ.get("OTEL_EXPORTER_OTLP_ENDPOINT"):
        return False
    from opentelemetry.sdk.resources import Resource
    from opentelemetry.sdk.trace import TracerProvider
    from opentelemetry.sdk.trace.export import BatchSpanProcessor, SimpleSpanProcessor

    provider = TracerProvider(resource=Resource.create({"service.name": service}))
    if exporter:
        provider.add_span_processor(SimpleSpanProcessor(exporter))
    else:
        from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter

        provider.add_span_processor(BatchSpanProcessor(OTLPSpanExporter()))
    _tracer = provider.get_tracer("streampulse")
    return True


@contextmanager
def span(name: str, **facts: str | int | float) -> Iterator[Any]:
    """Times a piece of work. An error inside is recorded and passed on."""
    if _tracer is None:
        yield None
        return
    with _tracer.start_as_current_span(name, attributes=facts) as current:
        yield current
