"""Market data fetching with in-memory TTL cache and local file cache for historical periods."""

import json
import os
from datetime import datetime
from pathlib import Path

from dotenv import load_dotenv

# .env より前に証明書設定が必要なため最初にロード
_PROJECT = Path(__file__).parent
load_dotenv(_PROJECT / ".env")

# ZScaler CA bundle — certifiバンドル + ZScaler証明書を結合して適用
def _setup_ssl():
    import certifi
    _zscaler = Path(
        os.environ.get("REQUESTS_CA_BUNDLE", "")
        or str(_PROJECT.parent / "ZscalerRootCertificate-2048-SHA256.crt")
    )
    if not (_zscaler.exists() and _zscaler.suffix == ".crt"):
        return
    _combined = _PROJECT / "combined_ca_bundle.crt"
    if not _combined.exists():
        _combined.write_text(
            Path(certifi.where()).read_text() + "\n" + _zscaler.read_text(),
            encoding="utf-8",
        )
    bundle = str(_combined)
    os.environ["REQUESTS_CA_BUNDLE"] = bundle
    os.environ["SSL_CERT_FILE"] = bundle
    # yfinance 1.x の new_session() をパッチして verify=bundle を注入
    try:
        import yfinance._http as _yf_http
        _orig_new_session = _yf_http.new_session
        def _patched_new_session():
            if _yf_http.HAS_CURL_CFFI:
                return _yf_http._backend.Session(impersonate="chrome", verify=bundle)
            s = _orig_new_session()
            s.verify = bundle
            return s
        _yf_http.new_session = _patched_new_session
    except Exception:
        pass

_setup_ssl()

import yfinance as yf

TICKER_MAP = {
    "GSPC": "^GSPC",
    "USDJPY": "JPY=X",
}

PERIOD_CONFIG = {
    "1d":  {"period": "5d",  "interval": "5m"},
    "1wk": {"period": "5d",  "interval": "30m"},
    "1mo": {"period": "1mo", "interval": "1d"},
    "1y":  {"period": "1y",  "interval": "1wk"},
}

CACHE_TTL = 300  # seconds
_cache: dict = {}

FILE_CACHE_PERIODS = {"1mo", "1y"}
_FILE_CACHE_DIR = _PROJECT / ".cache"


def _file_cache_path(ticker_key: str, period: str) -> Path:
    today = datetime.utcnow().strftime("%Y-%m-%d")
    return _FILE_CACHE_DIR / f"{ticker_key}_{period}_{today}.json"


def _load_file_cache(ticker_key: str, period: str) -> dict | None:
    path = _file_cache_path(ticker_key, period)
    if path.exists():
        return json.loads(path.read_text(encoding="utf-8"))
    return None


def _save_file_cache(ticker_key: str, period: str, data: dict) -> None:
    _FILE_CACHE_DIR.mkdir(exist_ok=True)
    _file_cache_path(ticker_key, period).write_text(
        json.dumps(data, ensure_ascii=False), encoding="utf-8"
    )


def get_data(ticker_key: str, period: str) -> dict:
    cache_key = (ticker_key, period)
    now = datetime.utcnow()

    if cache_key in _cache:
        fetched_at, data = _cache[cache_key]
        if (now - fetched_at).total_seconds() < CACHE_TTL:
            return data

    if period in FILE_CACHE_PERIODS:
        cached = _load_file_cache(ticker_key, period)
        if cached is not None:
            _cache[cache_key] = (now, cached)
            return cached

    symbol = TICKER_MAP.get(ticker_key, ticker_key)
    cfg = PERIOD_CONFIG.get(period, PERIOD_CONFIG["1mo"])

    df = yf.download(symbol, period=cfg["period"], interval=cfg["interval"],
                     progress=False, auto_adjust=True)

    if df.empty:
        return {"ticker": ticker_key, "period": period,
                "timestamps": [], "open": [], "high": [], "low": [], "close": []}

    if period == "1d":
        last_date = df.index[-1].date()
        df = df[df.index.date == last_date]
        if df.empty:
            df = yf.download(symbol, period=cfg["period"], interval=cfg["interval"],
                             progress=False, auto_adjust=True)

    # yfinance 0.2+ returns MultiIndex columns — flatten
    if hasattr(df.columns, "levels"):
        df.columns = df.columns.get_level_values(0)

    def _to_list(col):
        return [round(float(v), 4) if v == v else None for v in df[col]]

    data = {
        "ticker": ticker_key,
        "period": period,
        "timestamps": df.index.strftime("%Y-%m-%dT%H:%M:%S").tolist(),
        "open":  _to_list("Open"),
        "high":  _to_list("High"),
        "low":   _to_list("Low"),
        "close": _to_list("Close"),
    }
    if period in FILE_CACHE_PERIODS:
        _save_file_cache(ticker_key, period, data)
    _cache[cache_key] = (now, data)
    return data


if __name__ == "__main__":
    for ticker in ["GSPC", "USDJPY"]:
        for period in ["1d", "1mo"]:
            d = get_data(ticker, period)
            print(f"{ticker} {period}: {len(d['timestamps'])} points, "
                  f"latest close={d['close'][-1] if d['close'] else 'N/A'}")
