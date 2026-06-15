"""Claude Agent SDK integration for market report generation."""

import json
import logging
import os
from datetime import datetime
from pathlib import Path

import boto3

from claude_agent_sdk import (
    AssistantMessage,
    ClaudeAgentOptions,
    ClaudeSDKClient,
    ResultMessage,
    TextBlock,
    ToolUseBlock,
    ToolResultBlock,
    UserMessage,
    create_sdk_mcp_server,
    tool,
)

PROJECT_DIR = Path(__file__).parent
REPORTS_DIR = PROJECT_DIR / "reports"
REPORTS_DIR.mkdir(exist_ok=True)

SKILL_MD = (PROJECT_DIR / ".claude" / "skills" / "market-report" / "SKILL.md").read_text(encoding="utf-8")

REPORT_TYPE_LABELS = {
    "daily": "直近1日",
    "weekly": "直近1週間",
    "monthly": "直近1か月",
}

logger = logging.getLogger(__name__)


def _upload_to_s3(local_path: str, s3_filename: str) -> str:
    bucket = os.environ["STORAGE_BUCKET"]
    prefix = os.environ.get("STORAGE_PREFIX", "")
    key = f"{prefix}{s3_filename}"
    s3 = boto3.client("s3")
    s3.upload_file(local_path, bucket, key)
    return key


@tool(
    "save_report",
    "生成した市場レポートをmarkdownファイルとして保存する。report_typeはdaily/weekly/monthlyのいずれか。",
    {"report_type": str, "content": str},
)
async def save_report_tool(args: dict) -> dict:
    report_type = args["report_type"]
    content = args["content"]
    date_str = datetime.now().strftime("%Y%m%d")
    out_dir = REPORTS_DIR / date_str
    out_dir.mkdir(parents=True, exist_ok=True)
    path = out_dir / f"{report_type}.md"
    path.write_text(content, encoding="utf-8")
    logger.info("REPORT SAVED: %s", path)

    s3_key = None
    if os.environ.get("STORAGE_BUCKET"):
        s3_key = _upload_to_s3(str(path), f"reports/{date_str}/{report_type}.md")
        logger.info("REPORT UPLOADED TO S3: %s", s3_key)

    msg = f"保存完了: {path}"
    if s3_key:
        msg += f" (S3: {s3_key})"
    return {"content": [{"type": "text", "text": msg}]}


def _create_options(system_prompt: str) -> ClaudeAgentOptions:
    mcp_server = create_sdk_mcp_server("report", tools=[save_report_tool])
    return ClaudeAgentOptions(
        cwd=str(PROJECT_DIR),
        system_prompt=system_prompt + "\n\n---\n\n" + SKILL_MD,
        allowed_tools=["WebSearch", "mcp__report__save_report"],
        disallowed_tools=["AskUserQuestion"],
        mcp_servers={"report": mcp_server},
        permission_mode="acceptEdits",
        setting_sources=["project"],
    )


def _sse(event: str, data: dict) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


async def report_events(report_type: str, system_prompt: str):
    options = _create_options(system_prompt)
    today = datetime.now().strftime("%Y年%m月%d日")
    label = REPORT_TYPE_LABELS.get(report_type, report_type)
    prompt = (
        f"今日は{today}です。\n"
        f"市場レポート種別「{label}」（report_type={report_type}）を生成してください。\n"
        "WebSearchで最新のS&P500・USD/JPY（ドル円）関連ニュースや経済指標を複数回調査し、"
        "CLAUDE.mdのフォーマットに従いmarkdownレポートを作成して、save_reportツールで保存してください。"
    )

    async with ClaudeSDKClient(options=options) as client:
        await client.query(prompt)
        async for message in client.receive_response():
            if isinstance(message, AssistantMessage):
                for block in message.content:
                    if isinstance(block, ToolUseBlock):
                        logger.info("TOOL: %s", block.name)
                        yield _sse("tool_start", {"name": block.name})
                    elif isinstance(block, TextBlock) and block.text.strip():
                        yield _sse("delta", {"text": block.text})
            elif isinstance(message, UserMessage):
                for block in message.content:
                    if isinstance(block, ToolResultBlock) and block.is_error:
                        text = block.content if isinstance(block.content, str) else str(block.content)
                        logger.warning("TOOL ERROR: %s", text[:200])
                        yield _sse("delta", {"text": f"\n\n> ツール実行エラー: {text}\n\n"})
            elif isinstance(message, ResultMessage):
                if message.is_error:
                    logger.error("RESULT ERROR: %s", message)
                yield _sse("done", {"report_type": report_type})
                break
