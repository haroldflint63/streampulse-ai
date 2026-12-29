"""Storage against a server that speaks S3, and traces kept in memory."""

import shutil
from collections.abc import Iterator
from pathlib import Path

import boto3
import pytest
from moto.server import ThreadedMotoServer

from streampulse_media import trace
from streampulse_media.files import Files, sha256

KEY = "ab" * 16


@pytest.fixture
def s3(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    server = ThreadedMotoServer(port=0)
    server.start()
    host, port = server.get_host_and_port()
    monkeypatch.setenv("AWS_ACCESS_KEY_ID", "test")
    monkeypatch.setenv("AWS_SECRET_ACCESS_KEY", "test")
    monkeypatch.setenv("S3_ENDPOINT", f"http://{host}:{port}")
    monkeypatch.setenv("S3_REGION", "us-east-1")
    monkeypatch.setenv("S3_BUCKET", "films")
    boto3.client("s3", endpoint_url=f"http://{host}:{port}", region_name="us-east-1").create_bucket(
        Bucket="films"
    )
    yield
    server.stop()


def test_another_machine_finds_files_in_the_bucket(s3: None, tmp_path: Path) -> None:
    one, two = Files(tmp_path / "one"), Files(tmp_path / "two")
    upload = tmp_path / "film"
    upload.write_bytes(b"moving pictures")
    digest = sha256(upload)
    one.adopt(upload, digest)
    with one.work(KEY) as folder:
        (folder / "hls").mkdir()
        (folder / "hls" / "a.ts").write_text("part")
        (folder / "result.json").write_text("{}")
        one.publish(folder, KEY)

    assert two.fetch(digest[:16]).read_bytes() == b"moving pictures"
    assert two.output_file(KEY, "hls/a.ts").read_text() == "part"
    assert list((two.root / "work").iterdir()) == []

    shutil.rmtree(one.root)
    assert Files(one.root).output_file(KEY, "hls/a.ts").read_text() == "part"

    two.forget(digest[:16])
    assert not two.fetch(digest[:16]).exists()


def test_a_half_sent_job_is_not_finished(s3: None, tmp_path: Path) -> None:
    files, other = Files(tmp_path), "cd" * 16
    part = tmp_path / "video.mp4"
    part.write_text("half")
    files.bucket.put(part, "outputs", other, "video.mp4")
    assert not files.restore(other).exists()
    with pytest.raises(FileNotFoundError):
        files.output_file(other, "video.mp4")


def test_traces_time_the_work_and_keep_the_error(monkeypatch: pytest.MonkeyPatch) -> None:
    from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter

    monkeypatch.delenv("OTEL_EXPORTER_OTLP_ENDPOINT", raising=False)
    assert trace.start("test") is False
    with trace.span("nothing") as nothing:
        assert nothing is None
    kept = InMemorySpanExporter()
    monkeypatch.setattr(trace, "_tracer", None)
    assert trace.start("test", kept)
    with pytest.raises(ValueError), trace.span("job qc", worker="a"):
        raise ValueError("broke")
    (seen,) = kept.get_finished_spans()
    assert seen.name == "job qc" and seen.attributes == {"worker": "a"}
    assert not seen.status.is_ok and seen.events[0].name == "exception"
