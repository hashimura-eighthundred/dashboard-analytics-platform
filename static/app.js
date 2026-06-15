'use strict';

const PERIODS = ['1d', '1wk', '1mo', '1y'];
const PERIOD_LABELS = { '1d': '1日', '1wk': '1週間', '1mo': '1か月', '1y': '1年' };
const TYPE_LABELS = { daily: '直近1日', weekly: '直近1週間', monthly: '直近1か月' };

let currentPeriod = '1mo';
let refreshCountdown = 300;
let refreshTimer = null;
let activeReportBtn = null;

// ---- Plotly helpers ----

const PLOTLY_LAYOUT_BASE = {
  paper_bgcolor: 'transparent',
  plot_bgcolor: 'transparent',
  font: { color: '#8b949e', size: 11 },
  margin: { l: 50, r: 20, t: 10, b: 40 },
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
      title: { text: title, font: { color: '#c9d1d9', size: 13 }, x: 0.02 },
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

// ---- Tabs ----

function initTabs() {
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
      document.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById(`tab-${btn.dataset.tab}`).classList.add('active');
      if (btn.dataset.tab === 'reports') loadReportList();
    });
  });
}

// ---- Report list ----

async function loadReportList() {
  const container = document.getElementById('report-list-inner');
  container.innerHTML = '<div class="loading">読み込み中...</div>';
  try {
    const res = await fetch('/api/reports');
    const items = await res.json();
    if (items.length === 0) {
      container.innerHTML = '<div class="loading">レポートがありません</div>';
      return;
    }
    container.innerHTML = '';
    items.forEach(item => {
      const group = document.createElement('div');
      group.className = 'report-date-group';
      const label = document.createElement('div');
      label.className = 'report-date-label';
      label.textContent = formatDate(item.date);
      group.appendChild(label);
      item.types.forEach(type => {
        const btn = document.createElement('button');
        btn.className = 'report-item-btn';
        btn.textContent = TYPE_LABELS[type] || type;
        btn.dataset.date = item.date;
        btn.dataset.type = type;
        btn.addEventListener('click', () => {
          if (activeReportBtn) activeReportBtn.classList.remove('active');
          btn.classList.add('active');
          activeReportBtn = btn;
          loadReport(item.date, type);
        });
        group.appendChild(btn);
      });
      container.appendChild(group);
    });
  } catch (e) {
    container.innerHTML = `<div class="loading" style="color:#f85149">エラー: ${e.message}</div>`;
  }
}

function formatDate(dateStr) {
  // "20260615" → "2026/06/15"
  return `${dateStr.slice(0, 4)}/${dateStr.slice(4, 6)}/${dateStr.slice(6, 8)}`;
}

async function loadReport(date, type) {
  const viewer = document.getElementById('report-viewer');
  viewer.innerHTML = '<div class="loading">読み込み中...</div>';
  try {
    const res = await fetch(`/api/reports/${date}/${type}`);
    const data = await res.json();
    if (data.error) throw new Error(data.error);
    viewer.innerHTML = marked.parse(data.content);
  } catch (e) {
    viewer.innerHTML = `<div class="loading" style="color:#f85149">エラー: ${e.message}</div>`;
  }
}

// ---- Report generation ----

function initGeneratePanel() {
  const btn = document.getElementById('generate-btn');
  const log = document.getElementById('generate-log');
  const select = document.getElementById('report-type-select');

  btn.addEventListener('click', () => {
    const type = select.value;
    btn.disabled = true;
    log.className = 'generate-log visible';
    log.textContent = `[${type}] レポート生成を開始します...\n`;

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

    src.addEventListener('done', e => {
      src.close();
      btn.disabled = false;
      log.textContent += `\n✅ 保存完了\n`;
      log.scrollTop = log.scrollHeight;
      loadReportList();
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

    // fallback: EventSource の onerror (接続失敗)
    src.onerror = () => {
      if (src.readyState === EventSource.CLOSED) return;
      src.close();
      btn.disabled = false;
      log.textContent += '\n❌ SSE接続が切断されました\n';
    };
  });
}

// ---- Init ----

document.addEventListener('DOMContentLoaded', () => {
  initTabs();
  initPeriodSelector();
  fetchCharts();
  startRefreshTimer();
  initGeneratePanel();
});
