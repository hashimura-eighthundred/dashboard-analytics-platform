'use strict';

const PERIODS = ['1d', '1wk', '1mo', '1y'];
const PERIOD_LABELS = { '1d': '1日', '1wk': '1週間', '1mo': '1か月', '1y': '1年' };
const TYPE_LABELS = { daily: '日次', weekly: '週次', monthly: '月次' };

let currentPeriod = '1mo';
let refreshCountdown = 300;
let refreshTimer = null;
let currentReportType = 'daily';

// ---- Plotly helpers ----

const PLOTLY_LAYOUT_BASE = {
  paper_bgcolor: 'transparent',
  plot_bgcolor: 'transparent',
  font: { color: '#8b949e', size: 11 },
  margin: { l: 12, r: 64, t: 40, b: 40 },
  xaxis: {
    gridcolor: '#21262d',
    linecolor: '#30363d',
    rangeslider: { visible: false },
  },
  yaxis: {
    gridcolor: '#21262d',
    linecolor: '#30363d',
    side: 'right',
  },
};

function buildTrace(data, name) {
  return {
    x: data.timestamps,
    open: data.open,
    high: data.high,
    low: data.low,
    close: data.close,
    type: 'candlestick',
    name,
    increasing: { line: { color: '#3fb950' }, fillcolor: '#3fb950' },
    decreasing: { line: { color: '#f85149' }, fillcolor: '#f85149' },
  };
}

async function fetchChart(ticker, divId, title) {
  const el = document.getElementById(divId);
  el.innerHTML = `<div class="loading">読み込み中...</div>`;
  try {
    const res = await fetch(`/api/market-data?ticker=${ticker}&period=${currentPeriod}`);
    const data = await res.json();
    if (data.error) throw new Error(data.error);
    if (!data.timestamps || data.timestamps.length === 0) {
      el.innerHTML = `<div class="loading">データなし（市場休場の可能性）</div>`;
      return;
    }
    el.innerHTML = '';
    const trace = buildTrace(data, ticker);
    const layout = {
      ...PLOTLY_LAYOUT_BASE,
      title: { text: title, font: { color: '#c9d1d9', size: 13 }, x: 0.02, xanchor: 'left' },
    };
    Plotly.newPlot(divId, [trace], layout, { responsive: true, displayModeBar: false });
  } catch (e) {
    el.innerHTML = `<div class="loading" style="color:#f85149">エラー: ${e.message}</div>`;
  }
}

function fetchCharts() {
  fetchChart('GSPC', 'chart-gspc', 'S&P 500 (^GSPC)');
  fetchChart('USDJPY', 'chart-usdjpy', 'USD/JPY (ドル円)');
}

// ---- Period selector ----

function initPeriodSelector() {
  const toolbar = document.getElementById('period-selector');
  PERIODS.forEach(p => {
    const btn = document.createElement('button');
    btn.className = 'period-btn' + (p === currentPeriod ? ' active' : '');
    btn.textContent = PERIOD_LABELS[p];
    btn.dataset.period = p;
    btn.addEventListener('click', () => {
      document.querySelectorAll('.period-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      currentPeriod = p;
      fetchCharts();
    });
    toolbar.appendChild(btn);
  });
}

// ---- Auto-refresh countdown ----

function startRefreshTimer() {
  refreshCountdown = 300;
  clearInterval(refreshTimer);
  refreshTimer = setInterval(() => {
    refreshCountdown--;
    const m = Math.floor(refreshCountdown / 60);
    const s = String(refreshCountdown % 60).padStart(2, '0');
    const el = document.getElementById('refresh-status');
    if (el) el.textContent = `次回自動更新: ${m}:${s}`;
    if (refreshCountdown <= 0) {
      fetchCharts();
      refreshCountdown = 300;
    }
  }, 1000);
}

// ---- Report section ----

function getTodayStr() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}${m}${d}`;
}

async function loadTodayReport(type) {
  const area = document.getElementById('report-content-area');
  area.innerHTML = '<div class="loading">読み込み中...</div>';

  const today = getTodayStr();
  try {
    const res = await fetch(`/api/reports/${today}/${type}`);
    if (res.status === 404) {
      renderEmptyState(area, type);
      return;
    }
    const data = await res.json();
    if (data.error) {
      renderEmptyState(area, type);
      return;
    }
    area.innerHTML = `<div class="report-viewer">${marked.parse(data.content)}</div>`;
  } catch (e) {
    renderEmptyState(area, type);
  }
}

function renderEmptyState(area, type) {
  area.innerHTML = `
    <div class="report-empty">
      <p class="report-empty-msg">レポートが未作成です。</p>
      <button class="btn-generate" id="generate-btn" data-type="${type}">
        ${TYPE_LABELS[type]}レポートを作成
      </button>
      <div id="generate-log" class="generate-log"></div>
    </div>
  `;
  document.getElementById('generate-btn').addEventListener('click', () => startGenerate(type));
}

function startGenerate(type) {
  const btn = document.getElementById('generate-btn');
  const log = document.getElementById('generate-log');
  btn.disabled = true;
  log.className = 'generate-log visible';
  log.textContent = `[${TYPE_LABELS[type]}] レポート生成を開始します...\n`;

  const src = new EventSource(`/api/generate-report?type=${type}`);

  src.addEventListener('tool_start', e => {
    const d = JSON.parse(e.data);
    log.textContent += `🔧 ツール: ${d.name}\n`;
    log.scrollTop = log.scrollHeight;
  });

  src.addEventListener('delta', e => {
    const d = JSON.parse(e.data);
    log.textContent += d.text;
    log.scrollTop = log.scrollHeight;
  });

  src.addEventListener('done', () => {
    src.close();
    log.textContent += `\n✅ 保存完了\n`;
    log.scrollTop = log.scrollHeight;
    setTimeout(() => loadTodayReport(type), 500);
  });

  src.addEventListener('error', e => {
    src.close();
    btn.disabled = false;
    try {
      const d = JSON.parse(e.data);
      log.textContent += `\n❌ エラー: ${d.message}\n`;
    } catch {
      log.textContent += '\n❌ 接続エラー\n';
    }
    log.scrollTop = log.scrollHeight;
  });

  src.onerror = () => {
    if (src.readyState === EventSource.CLOSED) return;
    src.close();
    btn.disabled = false;
    log.textContent += '\n❌ SSE接続が切断されました\n';
  };
}

function initReportSection() {
  document.querySelectorAll('.report-type-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.report-type-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      currentReportType = btn.dataset.type;
      loadTodayReport(currentReportType);
    });
  });
  loadTodayReport(currentReportType);
}

// ---- Init ----

function initResizeHandle() {
  const handle = document.getElementById('resize-handle');
  const chartsRow = document.querySelector('.charts-row');
  let dragging = false;
  let startY = 0;
  let startHeight = 0;

  handle.addEventListener('mousedown', e => {
    dragging = true;
    startY = e.clientY;
    startHeight = chartsRow.offsetHeight;
    handle.classList.add('dragging');
    document.body.style.cursor = 'ns-resize';
    document.body.style.userSelect = 'none';
  });

  document.addEventListener('mousemove', e => {
    if (!dragging) return;
    const delta = e.clientY - startY;
    const newHeight = Math.max(120, Math.min(startHeight + delta, window.innerHeight - 200));
    chartsRow.style.height = newHeight + 'px';
  });

  document.addEventListener('mouseup', () => {
    if (!dragging) return;
    dragging = false;
    handle.classList.remove('dragging');
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
    Plotly.Plots.resize(document.getElementById('chart-gspc'));
    Plotly.Plots.resize(document.getElementById('chart-usdjpy'));
  });
}

document.addEventListener('DOMContentLoaded', () => {
  initPeriodSelector();
  fetchCharts();
  startRefreshTimer();
  initReportSection();
  initResizeHandle();
});
