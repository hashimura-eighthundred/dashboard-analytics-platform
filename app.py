"""Dashboard Analytics Platform — Flask web application."""

import asyncio
import logging
import os
import sys
from pathlib import Path

import boto3
from botocore.exceptions import ClientError
from dotenv import load_dotenv
from flask import Flask, Response, jsonify, render_template, request, stream_with_context
from claude_agent_sdk import ClaudeSDKError

PROJECT_DIR = Path(__file__).parent
load_dotenv(PROJECT_DIR / ".env")

REPORTS_DIR = PROJECT_DIR / "reports"
REPORTS_DIR.mkdir(exist_ok=True)

_LOG_FMT = "%(asctime)s %(levelname)-8s %(name)s %(message)s"


def _setup_logging():
    stream_h = logging.StreamHandler(sys.stdout)
    stream_h.setFormatter(logging.Formatter(_LOG_FMT))
    root = logging.getLogger()
    root.setLevel(logging.INFO)
    root.addHandler(stream_h)
    logging.getLogger("werkzeug").propagate = False


_setup_logging()
logger = logging.getLogger(__name__)

import market_data
from report_agent import report_events

MODEL = os.getenv("ANTHROPIC_MODEL", "claude-sonnet-4-6")
system_prompt = (PROJECT_DIR / "CLAUDE.md").read_text(encoding="utf-8")

app = Flask(__name__)


def _s3_enabled():
    return bool(os.getenv("STORAGE_BUCKET"))


def _sync_stream(async_gen):
    loop = asyncio.new_event_loop()
    it = async_gen.__aiter__()
    try:
        while True:
            try:
                yield loop.run_until_complete(it.__anext__())
            except StopAsyncIteration:
                break
    finally:
        loop.run_until_complete(it.aclose())
        loop.close()


@app.get("/")
def index():
    return render_template("index.html", model=MODEL)


@app.get("/healthz")
def healthz():
    return jsonify({"status": "ok", "model": MODEL})


@app.get("/api/market-data")
def api_market_data():
    ticker = request.args.get("ticker", "GSPC")
    period = request.args.get("period", "1mo")
    if ticker not in ("GSPC", "USDJPY"):
        return jsonify({"error": "invalid ticker"}), 400
    if period not in ("1d", "1wk", "1mo", "1y"):
        return jsonify({"error": "invalid period"}), 400
    try:
        data = market_data.get_data(ticker, period)
        return jsonify(data)
    except Exception as exc:
        logger.exception("market_data error")
        return jsonify({"error": str(exc)}), 500


@app.get("/api/generate-report")
def api_generate_report():
    report_type = request.args.get("type", "daily")
    if report_type not in ("daily", "weekly", "monthly"):
        return jsonify({"error": "invalid type"}), 400
    if not os.getenv("ANTHROPIC_API_KEY"):
        def _err():
            yield "event: error\ndata: {\"message\": \"ANTHROPIC_API_KEY が未設定です\"}\n\n"
        return Response(stream_with_context(_err()),
                        mimetype="text/event-stream",
                        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})

    logger.info("GENERATE REPORT: %s", report_type)

    def _stream():
        try:
            yield from _sync_stream(report_events(report_type, system_prompt))
        except ClaudeSDKError as exc:
            logger.exception("ClaudeSDKError")
            import json
            yield f"event: error\ndata: {json.dumps({'message': str(exc)}, ensure_ascii=False)}\n\n"
        except Exception as exc:
            logger.exception("Unexpected error")
            import json
            yield f"event: error\ndata: {json.dumps({'message': str(exc)}, ensure_ascii=False)}\n\n"

    return Response(
        stream_with_context(_stream()),
        mimetype="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@app.get("/api/reports")
def api_reports():
    if _s3_enabled():
        s3 = boto3.client("s3")
        bucket = os.getenv("STORAGE_BUCKET")
        prefix = os.getenv("STORAGE_PREFIX", "") + "reports/"
        date_map: dict = {}
        paginator = s3.get_paginator("list_objects_v2")
        for page in paginator.paginate(Bucket=bucket, Prefix=prefix):
            for obj in page.get("Contents", []):
                rel = obj["Key"][len(prefix):]
                parts = rel.split("/")
                if len(parts) == 2 and parts[0].isdigit():
                    date, fname = parts
                    date_map.setdefault(date, set()).add(fname.replace(".md", ""))
        items = [{"date": d, "types": sorted(list(t))} for d, t in sorted(date_map.items(), reverse=True)]
        return jsonify(items)

    if not REPORTS_DIR.exists():
        return jsonify([])
    items = []
    for date_dir in sorted(REPORTS_DIR.iterdir(), reverse=True):
        if not date_dir.is_dir() or not date_dir.name.isdigit():
            continue
        types = sorted([f.stem for f in date_dir.glob("*.md")])
        if types:
            items.append({"date": date_dir.name, "types": types})
    return jsonify(items)


@app.get("/api/reports/<date>/<report_type>")
def api_report_content(date: str, report_type: str):
    if not date.isdigit() or report_type not in ("daily", "weekly", "monthly"):
        return jsonify({"error": "invalid parameters"}), 400

    if _s3_enabled():
        s3 = boto3.client("s3")
        bucket = os.getenv("STORAGE_BUCKET")
        key = os.getenv("STORAGE_PREFIX", "") + f"reports/{date}/{report_type}.md"
        try:
            obj = s3.get_object(Bucket=bucket, Key=key)
            content = obj["Body"].read().decode("utf-8")
            return jsonify({"content": content, "date": date, "type": report_type})
        except ClientError as exc:
            if exc.response["Error"]["Code"] in ("NoSuchKey", "404"):
                return jsonify({"error": "not found"}), 404
            raise

    path = REPORTS_DIR / date / f"{report_type}.md"
    if not path.exists():
        return jsonify({"error": "not found"}), 404
    return jsonify({"content": path.read_text(encoding="utf-8"), "date": date, "type": report_type})


if __name__ == "__main__":
    port = int(os.getenv("PORT", "5002"))
    app.run(host="0.0.0.0", port=port, debug=os.getenv("FLASK_DEBUG") == "1")
