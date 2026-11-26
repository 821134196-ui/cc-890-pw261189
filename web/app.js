'use strict';

const DATA = JSON.parse(document.getElementById('report-data').textContent);
const SCHED_IDS = Object.keys(DATA.schedulers);
const KIND_NAME = {
  seq_read: '顺序读',
  random_write: '随机写',
  flush: '主动刷盘'
};

const state = {
  scenarioId: DATA.scenarios[0].id,
  scheduler: 'fifo',
  tailOnly: true,
  drill: null,
  theme: null
};

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

function clearHistogramPressed() {
  $$('.hist-bar').forEach((bar) => bar.setAttribute('aria-pressed', 'false'));
}

function setTimelineActive(batchId) {
  $$('.tl-row').forEach((row) => {
    const active = batchId !== null && batchId !== undefined && row.dataset.batch === batchId;
    row.classList.toggle('active', active);
    row.setAttribute('aria-pressed', active ? 'true' : 'false');
  });
}

function fmt(value, digits = 1) {
  if (value === null || value === undefined || Number.isNaN(value)) return '—';
  return Number(value).toFixed(digits);
}

function signedPct(newValue, baseValue) {
  if (!baseValue) return null;
  return ((newValue - baseValue) / baseValue) * 100;
}

function pctText(value, digits = 0) {
  if (value === null || value === undefined || Number.isNaN(value)) return '—';
  const sign = value > 0 ? '+' : '';
  return `${sign}${fmt(value, digits)}%`;
}

function scenario() {
  return DATA.scenarios.find((item) => item.id === state.scenarioId) || DATA.scenarios[0];
}

function run(schedulerId = state.scheduler) {
  return scenario().runs[schedulerId];
}

function h(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'html') node.innerHTML = value;
    else if (key.startsWith('on') && typeof value === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (key === 'ariaPressed') {
      node.setAttribute('aria-pressed', value ? 'true' : 'false');
    } else if (key.startsWith('aria-')) {
      node.setAttribute(key, typeof value === 'boolean' ? (value ? 'true' : 'false') : String(value));
    } else node.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
  return node;
}

function svg(tag, attrs = {}, ...children) {
  const NS = 'http://www.w3.org/2000/svg';
  const node = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key.startsWith('on') && typeof value === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else {
      node.setAttribute(key, value === true ? '' : String(value));
    }
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
  return node;
}

/* Tooltip ---------------------------------------------------------------- */

const tooltip = $('#tooltip');

function renderTooltipContent(title, rows) {
  tooltip.replaceChildren();
  tooltip.append(h('strong', { text: title }));
  rows.forEach((row) => {
    const [label, value, color] = row;
    const line = h('div', { class: 'tt-row' });
    if (color) {
      line.append(h('span', {
        style: `display:inline-flex;align-items:center;gap:6px;`,
      }, h('i', { style: `width:8px;height:8px;border-radius:2px;background:${color};display:inline-block;` }), label));
    } else {
      line.append(h('span', { text: label }));
    }
    line.append(h('b', { text: value }));
    tooltip.append(line);
  });
}

function showTooltip(event, title, rows) {
  renderTooltipContent(title, rows);
  tooltip.classList.add('show');
  moveTooltip(event);
}

function moveTooltip(event) {
  const padding = 14;
  const rect = tooltip.getBoundingClientRect();
  let x = event.clientX;
  let y = event.clientY;
  if (x - rect.width / 2 < 8) x = rect.width / 2 + 8;
  if (x + rect.width / 2 > window.innerWidth - 8) x = window.innerWidth - rect.width / 2 - 8;
  if (y - rect.height < 8) y = event.clientY + 18;
  tooltip.style.left = `${x}px`;
  tooltip.style.top = `${y}px`;
}

function hideTooltip() {
  tooltip.classList.remove('show');
}

function tipFromElement(event, title, rows) {
  const rect = event.currentTarget.getBoundingClientRect();
  showTooltip({ clientX: rect.left + rect.width / 2, clientY: rect.top }, title, rows);
}

/* Controls --------------------------------------------------------------- */

function prefersDark() {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: dark)').matches;
}

function initTheme() {
  let saved = null;
  try { saved = localStorage.getItem('blocklab-theme'); } catch (_) { /* file:// storage may fail */ }
  if (saved === 'light' || saved === 'dark') state.theme = saved;
  else if (prefersDark()) state.theme = 'dark';
  applyTheme();
}

function applyTheme() {
  if (state.theme) document.documentElement.dataset.theme = state.theme;
  else delete document.documentElement.dataset.theme;
  const button = $('#themeToggle');
  if (button) {
    const dark = document.documentElement.dataset.theme === 'dark' ||
      (!document.documentElement.dataset.theme && prefersDark());
    button.textContent = dark ? '☀ 浅色' : '☾ 深色';
    button.setAttribute('aria-pressed', dark ? 'true' : 'false');
  }
}

function renderControls() {
  const scenarioWrap = $('#scenarioButtons');
  scenarioWrap.replaceChildren();
  DATA.scenarios.forEach((item) => {
    scenarioWrap.append(h('button', {
      type: 'button',
      'aria-pressed': state.scenarioId === item.id,
      onclick: () => {
        state.scenarioId = item.id;
        const longest = longestOperation(run().ops);
        state.drill = { type: 'batch', batchId: longest.batch_id };
        renderAll();
      }
    }, item.name));
  });

  const schedWrap = $('#schedulerButtons');
  schedWrap.replaceChildren();
  SCHED_IDS.forEach((id) => {
    const meta = DATA.schedulers[id];
    schedWrap.append(h('button', {
      type: 'button',
      title: meta.description,
      'aria-pressed': state.scheduler === id,
      onclick: () => {
        state.scheduler = id;
        renderAll();
      }
    }, meta.short));
  });

  $('#schedulerSelect').value = state.scheduler;
}

function longestOperation(ops) {
  return ops.reduce((best, op) => (!best || op.total_ms > best.total_ms ? op : best), null);
}

function metaRow(label, value, title = '') {
  return h('div', { title }, h('span', { text: label }), h('strong', { text: value }));
}

function renderMeta() {
  $('#runMeta').replaceChildren(
    metaRow('设备文件', `${fmt(DATA.device.size_mib, 0)} MiB · 4 KiB block`, DATA.device.path),
    metaRow('对照规模', `${DATA.scenarios.length} 负载 × ${SCHED_IDS.length} 调度器`),
    metaRow('时钟', '确定性虚拟 ms'),
    metaRow('生成时间', DATA.generated_at.replace('T', ' ').replace('+00:00', ' UTC'))
  );
}

/* KPI and narrative ------------------------------------------------------ */

function renderKpis() {
  const current = run();
  const m = current.metrics;
  const fifo = scenario().runs.fifo.metrics;
  const flush = m.by_kind.flush;
  const tail = m.flush_tail;
  const flushDelta = signedPct(flush.p99_total_ms, fifo.by_kind.flush.p99_total_ms);
  const seqDelta = signedPct(
    m.seq_batch_throughput_median_mib_s,
    scenario().runs.seq_batch.metrics.seq_batch_throughput_median_mib_s
  );

  const queuePart = tail.avg_queue_ms;
  const servicePart = tail.avg_service_ms;
  const tailSum = Math.max(queuePart + servicePart, 0.001);

  const cards = [
    h('div', { class: 'card kpi' },
      h('div', { class: 'label', text: 'Flush p99 端到端延迟' }),
      h('div', { class: 'value' }, fmt(flush.p99_total_ms, 1), h('span', { class: 'unit', text: 'ms' })),
      h('div', {
        class: `delta ${flushDelta !== null && flushDelta < 0 ? 'good' : flushDelta > 5 ? 'bad' : ''}`,
        text: `相对 FIFO ${pctText(flushDelta)}；max ${fmt(flush.max_total_ms, 1)} ms`
      })
    ),
    h('div', { class: 'card kpi' },
      h('div', { class: 'label', text: 'Flush 长尾：排队 / 设备处理' }),
      h('div', { class: 'dual-value' },
        h('div', {}, h('strong', { text: fmt(queuePart, 1) }), h('span', { text: 'ms 排队' })),
        h('div', {}, h('strong', { text: fmt(servicePart, 1) }), h('span', { text: 'ms 处理' }))
      ),
      h('div', { class: 'mini-stack', 'aria-hidden': 'true' },
        h('i', { style: `width:${(queuePart / tailSum) * 100}%;background:var(--queue)` }),
        h('i', { style: `width:${(servicePart / tailSum) * 100}%;background:var(--aqua)` })
      ),
      h('div', { class: 'delta', text: tail.label })
    ),
    h('div', { class: 'card kpi' },
      h('div', { class: 'label', text: '顺序流吞吐（批次中位数）' }),
      h('div', { class: 'value' }, fmt(m.seq_batch_throughput_median_mib_s, 0), h('span', { class: 'unit', text: 'MiB/s' })),
      h('div', {
        class: `delta ${seqDelta !== null && seqDelta < -5 ? 'bad' : seqDelta > 2 ? 'good' : ''}`,
        text: `相对 Seq-Batch ${pctText(seqDelta)}；设备服务口径 ${fmt(m.seq_device_throughput_mib_s, 0)}`
      })
    ),
    h('div', { class: 'card kpi' },
      h('div', { class: 'label', text: '等待队列深度' }),
      h('div', { class: 'value' }, String(m.max_queue_depth), h('span', { class: 'unit', text: 'ops max' })),
      h('div', { class: 'delta', text: `平均 ${fmt(m.avg_queue_depth, 1)} ops；总等待 ${fmt(m.queue_wait_total_ms, 0)} ms·op` })
    )
  ];
  const root = $('#kpis');
  root.replaceChildren(...cards);
}

function dominanceBadge(dominance, label) {
  return h('span', { class: `badge ${dominance}` },
    h('i', { class: 'badge-mark', 'aria-hidden': 'true' }),
    label
  );
}

function renderVerdict() {
  const sc = scenario();
  const m = run().metrics;
  const seqBatch = sc.runs.seq_batch.metrics;
  const flushFirst = sc.runs.flush_first.metrics;
  const flushImprovement = signedPct(
    flushFirst.by_kind.flush.p99_total_ms,
    seqBatch.by_kind.flush.p99_total_ms
  );
  const throughputChange = signedPct(
    flushFirst.seq_batch_throughput_median_mib_s,
    seqBatch.seq_batch_throughput_median_mib_s
  );

  const root = $('#verdictCard');
  root.replaceChildren();
  root.append(
    h('div', { class: 'section-head' },
      h('div', {},
        h('h2', { text: '延迟究竟卡在哪里' }),
        h('p', { text: sc.question })
      )
    )
  );

  root.append(
    h('div', { class: 'callout' },
      h('div', { class: 'icon', text: '1' }),
      h('div', {},
        dominanceBadge(m.flush_tail.dominance, `当前调度器：${m.flush_tail.label}`),
        h('p', { style: 'margin-top:8px' },
          `Flush 长尾样本平均排队 `, h('strong', { text: `${fmt(m.flush_tail.avg_queue_ms, 1)} ms` }),
          `、设备处理 `, h('strong', { text: `${fmt(m.flush_tail.avg_service_ms, 1)} ms` }),
          `。灰色段长就是队列等待，绿段长则是 flush/设备服务。`
        )
      )
    ),
    h('div', { class: 'callout' },
      h('div', { class: 'icon', text: '2' }),
      h('div', {},
        h('span', { class: 'badge mixed', text: '吞吐 ↔ 尾延迟交换' }),
        h('p', { style: 'margin-top:8px' },
          `从 Seq-Batch 换成 Flush-Prio：flush p99 `,
          h('strong', { text: pctText(flushImprovement) }),
          `（${fmt(seqBatch.by_kind.flush.p99_total_ms, 1)}→${fmt(flushFirst.by_kind.flush.p99_total_ms, 1)} ms），`,
          `顺序流批次吞吐 `,
          h('strong', { text: pctText(throughputChange) }),
          `（${fmt(seqBatch.seq_batch_throughput_median_mib_s, 0)}→${fmt(flushFirst.seq_batch_throughput_median_mib_s, 0)} MiB/s）。`
        )
      )
    ),
    h('div', { class: 'callout' },
      h('div', { class: 'icon', text: '3' }),
      h('div', {},
        h('span', { class: sc.id === 'concentrated' ? 'badge queue' : 'badge device', text: sc.id === 'concentrated' ? '建议：尾延迟 SLO 紧张时调换优先级' : '建议：多数情况下保留 Deadline/攒批' }),
        sc.id === 'concentrated'
          ? h('p', { style: 'margin-top:8px' }, 'flush 成组到达且设备接近饱和，FIFO/Seq-Batch 会让 flush 排在长顺序读和随机写后面。若 flush p99 SLO 优先，Flush-Prio 或短截止时间有明确收益；代价是顺序流被 barrier 打断，等待被转移到读/写队列。')
          : h('p', { style: 'margin-top:8px' }, 'flush 间隔较大、队列通常较短；最差尾巴来自个别 flush 自身的设备尖峰，而不是排队。Flush-Prio 只能消除少量排队，不能消除设备尖峰，却会牺牲局部性。Deadline 通常是更划算的中间档。')
      )
    )
  );
}

function renderTradeoffCard() {
  const sc = scenario();
  const root = $('#tradeoffCard');
  const rows = SCHED_IDS.map((id) => {
    const m = sc.runs[id].metrics;
    return {
      id,
      flush: m.by_kind.flush.p99_total_ms,
      seq: m.seq_batch_throughput_median_mib_s,
      queue: m.max_queue_depth
    };
  });
  const maxFlush = Math.max(...rows.map((r) => r.flush));
  const maxSeq = Math.max(...rows.map((r) => r.seq));

  root.replaceChildren(
    h('h2', { text: '同负载调度器对照' }),
    h('p', { class: 'footnote', style: 'margin-top:0', text: '条越长代表该指标越高；点击任一行可切换详情调度器。' }),
    h('div', { class: 'table-wrap' },
      h('table', {},
        h('thead', {}, h('tr', {},
          h('th', { text: '调度器' }), h('th', { text: 'Flush p99' }), h('th', { text: '顺序 MiB/s' }), h('th', { text: '最大队列' })
        )),
        h('tbody', {}, ...rows.map((row) => h('tr', {
          class: `clickable ${state.scheduler === row.id ? 'selected' : ''}`,
          onclick: () => { state.scheduler = row.id; renderAll(); }
        },
          h('td', {}, h('strong', { text: DATA.schedulers[row.id].short })),
          h('td', {},
            h('div', { style: 'display:flex;align-items:center;gap:8px;justify-content:flex-end' },
              h('span', { style: `width:${(row.flush / maxFlush) * 70}px;height:7px;border-radius:999px;background:var(--aqua);display:inline-block` }),
              h('span', { class: 'mono', text: fmt(row.flush, 1) })
            )
          ),
          h('td', {},
            h('div', { style: 'display:flex;align-items:center;gap:8px;justify-content:flex-end' },
              h('span', { style: `width:${(row.seq / maxSeq) * 70}px;height:7px;border-radius:999px;background:var(--blue);display:inline-block` }),
              h('span', { class: 'mono', text: fmt(row.seq, 0) })
            )
          ),
          h('td', { class: 'mono', text: String(row.queue) })
        )))
      )
    ),
    h('p', { class: 'footnote', text: '下方图表和批次下钻均使用当前选中的调度器；顶部对照始终包含四种调度器。' })
  );
}

/* SVG grouped bars ------------------------------------------------------- */

function topRoundedBarPath(x, y, width, height, radius = 4) {
  const r = Math.max(0, Math.min(radius, width / 2, height));
  return [
    `M ${x} ${y + height}`,
    `L ${x} ${y + r}`,
    `Q ${x} ${y} ${x + r} ${y}`,
    `L ${x + width - r} ${y}`,
    `Q ${x + width} ${y} ${x + width} ${y + r}`,
    `L ${x + width} ${y + height}`,
    'Z'
  ].join(' ');
}

function groupedBarChart(container, config) {
  container.replaceChildren();
  const width = 560;
  const height = 270;
  const margin = { top: 24, right: 12, bottom: 54, left: 46 };
  const plotW = width - margin.left - margin.right;
  const plotH = height - margin.top - margin.bottom;
  const labels = config.labels;
  const series = config.series;
  const maxValue = config.maxValue || Math.max(...series.flatMap((s) => s.values)) * 1.12 || 1;
  const y = (v) => margin.top + plotH - (v / maxValue) * plotH;
  const groupW = plotW / labels.length;
  const barGap = 3;
  const barW = Math.min(22, (groupW * 0.68 - barGap * (series.length - 1)) / series.length);

  const chart = svg('svg', { class: 'chart', viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': config.ariaLabel || config.title });

  const tickCount = 4;
  for (let i = 0; i <= tickCount; i += 1) {
    const value = (maxValue / tickCount) * i;
    const yy = y(value);
    chart.append(svg('line', { x1: margin.left, x2: width - margin.right, y1: yy, y2: yy, stroke: 'var(--grid)', 'stroke-width': 1 }));
    chart.append(svg('text', {
      x: margin.left - 8, y: yy + 4, 'text-anchor': 'end',
      fill: 'var(--text-muted)', 'font-size': 11, text: fmt(value, config.tickDigits ?? 0)
    }, fmt(value, config.tickDigits ?? 0)));
  }

  labels.forEach((label, groupIndex) => {
    const groupX = margin.left + groupW * groupIndex;
    const groupCenter = groupX + groupW / 2;
    chart.append(svg('text', {
      x: groupCenter, y: height - margin.bottom + 20,
      'text-anchor': 'middle', fill: 'var(--text-secondary)', 'font-size': 11,
      text: label
    }, label));

    const totalBarsW = series.length * barW + (series.length - 1) * barGap;
    const startX = groupCenter - totalBarsW / 2;
    const hit = svg('rect', {
      x: groupX + 2, y: margin.top, width: groupW - 4, height: plotH + 28,
      fill: 'transparent', role: 'button', tabindex: 0,
      'aria-label': `${label}，点击切换调度器`
    });
    if (config.onGroupClick) {
      hit.style.cursor = 'pointer';
      hit.addEventListener('click', () => config.onGroupClick(groupIndex));
      hit.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          config.onGroupClick(groupIndex);
        }
      });
      hit.addEventListener('focus', (event) => tipFromElement(event, `${label} · 点击切换调度器`,
        config.series.map((ser) => [ser.name, `${fmt(ser.values[groupIndex], config.valueDigits ?? 1)} ${config.unit || ''}`, ser.color])
      ));
      hit.addEventListener('blur', hideTooltip);
    }
    chart.append(hit);

    series.forEach((ser, seriesIndex) => {
      const value = ser.values[groupIndex];
      const xx = startX + seriesIndex * (barW + barGap);
      const yy = y(value);
      const hgt = Math.max(2, margin.top + plotH - yy);
      const bar = svg('path', {
        d: topRoundedBarPath(xx, yy, barW, hgt, 4),
        fill: ser.color,
        stroke: config.selectedIndex === groupIndex ? 'var(--text-primary)' : 'none',
        'stroke-width': config.selectedIndex === groupIndex ? 1.5 : 0
      });
      const rows = [[ser.name, `${fmt(value, config.valueDigits ?? 1)} ${config.unit || ''}`, ser.color]];
      if (config.extraRows) rows.push(...config.extraRows(groupIndex));
      bar.addEventListener('pointerenter', (event) => showTooltip(event, labels[groupIndex], rows));
      bar.addEventListener('pointermove', moveTooltip);
      bar.addEventListener('pointerleave', hideTooltip);
      bar.addEventListener('focus', (event) => tipFromElement(event, labels[groupIndex], rows));
      bar.addEventListener('blur', hideTooltip);
      if (config.onGroupClick) {
        bar.style.cursor = 'pointer';
        bar.addEventListener('click', () => config.onGroupClick(groupIndex));
      }
      chart.append(bar);

      if (series.length === 1 || ser.labelValues) {
        chart.append(svg('text', {
          x: xx + barW / 2, y: yy - 6, 'text-anchor': 'middle',
          fill: 'var(--text-secondary)', 'font-size': 10.5,
          text: fmt(value, config.valueDigits ?? 0)
        }, fmt(value, config.valueDigits ?? 0)));
      }
    });
  });

  container.append(chart);
}

function renderLegends() {
  $('#flushLegend').replaceChildren(
    h('span', {}, h('i', { class: 'swatch', style: 'background:var(--blue-light)' }), 'p95'),
    h('span', {}, h('i', { class: 'swatch', style: 'background:var(--blue-dark)' }), 'p99')
  );
  $('#seqLegend').replaceChildren(
    h('span', {}, h('i', { class: 'swatch', style: 'background:var(--blue-dark)' }), '批次顺序流中位数'),
    h('span', {}, h('i', { class: 'swatch', style: 'background:var(--blue-light)' }), '设备服务口径')
  );
  $('#queueLegend').replaceChildren(
    h('span', {}, h('i', { class: 'swatch', style: 'background:var(--blue-light)' }), '平均队列深度'),
    h('span', {}, h('i', { class: 'swatch', style: 'background:var(--blue-dark)' }), '最大队列深度')
  );
}

function renderComparisonCharts() {
  const sc = scenario();
  const labels = SCHED_IDS.map((id) => DATA.schedulers[id].short);
  const selectedIndex = SCHED_IDS.indexOf(state.scheduler);

  groupedBarChart($('#flushChart'), {
    title: 'Flush p95 and p99 by scheduler',
    ariaLabel: '四种调度器的 flush p95 和 p99 延迟',
    labels,
    unit: 'ms',
    selectedIndex,
    onGroupClick: (i) => { state.scheduler = SCHED_IDS[i]; renderAll(); },
    series: [
      { name: 'Flush p95', color: 'var(--blue-light)', values: SCHED_IDS.map((id) => sc.runs[id].metrics.by_kind.flush.p95_total_ms) },
      { name: 'Flush p99', color: 'var(--blue-dark)', values: SCHED_IDS.map((id) => sc.runs[id].metrics.by_kind.flush.p99_total_ms) }
    ]
  });

  groupedBarChart($('#seqChart'), {
    title: 'Sequential throughput by scheduler',
    ariaLabel: '四种调度器的顺序吞吐',
    labels,
    unit: 'MiB/s',
    valueDigits: 0,
    tickDigits: 0,
    selectedIndex,
    onGroupClick: (i) => { state.scheduler = SCHED_IDS[i]; renderAll(); },
    series: [
      { name: '批次顺序流', color: 'var(--blue-dark)', values: SCHED_IDS.map((id) => sc.runs[id].metrics.seq_batch_throughput_median_mib_s) },
      { name: '设备服务口径', color: 'var(--blue-light)', values: SCHED_IDS.map((id) => sc.runs[id].metrics.seq_device_throughput_mib_s) }
    ]
  });

  groupedBarChart($('#queueChart'), {
    title: 'Queue depth by scheduler',
    ariaLabel: '四种调度器的平均和最大队列深度',
    labels,
    unit: 'ops',
    valueDigits: 0,
    tickDigits: 0,
    selectedIndex,
    onGroupClick: (i) => { state.scheduler = SCHED_IDS[i]; renderAll(); },
    series: [
      { name: '平均深度', color: 'var(--blue-light)', values: SCHED_IDS.map((id) => sc.runs[id].metrics.avg_queue_depth) },
      { name: '最大深度', color: 'var(--blue-dark)', values: SCHED_IDS.map((id) => sc.runs[id].metrics.max_queue_depth) }
    ]
  });

  renderDeviceStacks();
  renderComparisonTable();
  renderLegends();
}

function renderDeviceStacks() {
  const root = $('#deviceStack');
  root.replaceChildren();
  const sc = scenario();
  const maxHorizon = Math.max(...SCHED_IDS.map((id) => sc.runs[id].metrics.horizon_ms));
  const kindMeta = [
    ['seq_read', '顺序读', 'var(--blue)'],
    ['random_write', '随机写', 'var(--orange)'],
    ['flush', '刷盘', 'var(--aqua)']
  ];

  SCHED_IDS.forEach((id) => {
    const m = sc.runs[id].metrics;
    const total = m.horizon_ms;
    const row = h('div', { style: 'display:grid;grid-template-columns:104px 1fr 58px;gap:10px;align-items:center;margin:12px 0' });
    row.append(h('button', {
      class: `chip ${state.scheduler === id ? 'active' : ''}`,
      style: 'justify-self:start',
      onclick: () => { state.scheduler = id; renderAll(); },
      text: DATA.schedulers[id].short
    }));
    const track = h('div', {
      style: 'display:flex;height:18px;border-radius:5px;overflow:hidden;gap:2px;background:var(--surface-2)',
      'aria-label': `${DATA.schedulers[id].name} device service time`
    });
    kindMeta.forEach(([kind, label, color]) => {
      const value = m.service_by_kind_ms[kind] || 0;
      const width = (value / maxHorizon) * 100;
      if (value <= 0) return;
      const seg = h('i', {
        style: `display:block;height:100%;width:${width}%;background:${color};border-radius:3px;cursor:default`,
        tabindex: 0,
        role: 'img',
        'aria-label': `${label} ${fmt(value, 1)} ms`
      });
      const rows = [[label, `${fmt(value, 1)} ms`, color], ['占整个虚拟运行', `${fmt((value / total) * 100, 1)}%`]];
      seg.addEventListener('pointerenter', (e) => showTooltip(e, DATA.schedulers[id].short, rows));
      seg.addEventListener('pointermove', moveTooltip);
      seg.addEventListener('pointerleave', hideTooltip);
      seg.addEventListener('focus', (e) => tipFromElement(e, DATA.schedulers[id].short, rows));
      seg.addEventListener('blur', hideTooltip);
      track.append(seg);
    });
    row.append(track);
    row.append(h('span', { class: 'mono', style: 'text-align:right;color:var(--text-secondary)', text: `${fmt(m.device_busy_share * 100, 0)}%` }));
    root.append(row);
  });
  root.append(h('div', { class: 'legend' },
    ...kindMeta.map(([, label, color]) => h('span', {}, h('i', { class: 'swatch', style: `background:${color}` }), label)),
    h('span', { class: 'mono', text: '右侧百分比 = 设备繁忙占 makespan' })
  ));
}

function renderComparisonTable() {
  const root = $('#comparisonTable');
  const sc = scenario();
  root.replaceChildren(
    h('thead', {}, h('tr', {},
      ...['调度器', 'Flush p50', 'Flush p95', 'Flush p99', '顺序批次 MiB/s', '顺序设备 MiB/s', '平均/最大队列', '服务 ms：读/写/刷', '设备繁忙', '长尾归属'].map((x) => h('th', { text: x }))
    )),
    h('tbody', {}, ...SCHED_IDS.map((id) => {
      const m = sc.runs[id].metrics;
      const f = m.by_kind.flush;
      return h('tr', {
        class: `clickable ${state.scheduler === id ? 'selected' : ''}`,
        onclick: () => { state.scheduler = id; renderAll(); }
      },
        h('td', {}, h('strong', { text: DATA.schedulers[id].name })),
        h('td', { class: 'mono', text: fmt(f.p50_total_ms) }),
        h('td', { class: 'mono', text: fmt(f.p95_total_ms) }),
        h('td', { class: 'mono', text: fmt(f.p99_total_ms) }),
        h('td', { class: 'mono', text: fmt(m.seq_batch_throughput_median_mib_s, 0) }),
        h('td', { class: 'mono', text: fmt(m.seq_device_throughput_mib_s, 0) }),
        h('td', { class: 'mono', text: `${fmt(m.avg_queue_depth, 1)} / ${m.max_queue_depth}` }),
        h('td', {
          class: 'mono',
          text: `${fmt(m.service_by_kind_ms.seq_read, 0)} / ${fmt(m.service_by_kind_ms.random_write, 0)} / ${fmt(m.service_by_kind_ms.flush, 0)}`
        }),
        h('td', { class: 'mono', text: `${fmt(m.device_busy_share * 100, 1)}%` }),
        h('td', { text: m.flush_tail.label })
      );
    }))
  );
}

/* Histogram and timeline ------------------------------------------------- */

function histogramBins(ops, binCount = 22, fixedMax = null) {
  const max = fixedMax ?? Math.max(...ops.map((op) => op.total_ms));
  const width = max / binCount || 1;
  const bins = Array.from({ length: binCount }, (_, i) => ({
    lo: i * width,
    hi: (i + 1) * width,
    ops: []
  }));
  ops.forEach((op) => {
    let index = Math.floor(op.total_ms / width);
    if (index >= binCount) index = binCount - 1;
    bins[index].ops.push(op);
  });
  return { bins, max, width };
}

function currentHistogramBins() {
  const histogramMax = Math.max(
    ...SCHED_IDS.flatMap((id) => scenario().runs[id].ops.map((op) => op.total_ms))
  );
  return histogramBins(run().ops, 22, histogramMax);
}

function renderHistogram() {
  const root = $('#histogram');
  root.replaceChildren();
  const ops = run().ops;
  const { bins, max } = currentHistogramBins();
  const maxCount = Math.max(...bins.map((b) => b.ops.length), 1);
  const cut = run().metrics.tail.cut_ms;

  const bars = h('div', {
    class: 'hist-bars',
    role: 'group',
    'aria-label': '延迟分布柱，点击柱条下钻',
    style: `grid-template-columns:repeat(${bins.length}, minmax(8px, 1fr));`
  });
  bins.forEach((bin, index) => {
    const tail = bin.hi > cut;
    const selected = state.drill?.type === 'bin' && (
      state.drill.index === index ||
      (state.drill.index === undefined &&
        Math.abs(state.drill.lo - bin.lo) < 0.001 &&
        Math.abs(state.drill.hi - bin.hi) < 0.001)
    );
    const bar = h('button', {
      type: 'button',
      class: `hist-bar ${tail ? 'tail' : ''}`,
      'aria-pressed': selected,
      'aria-label': `${fmt(bin.lo, 1)} 到 ${fmt(bin.hi, 1)} ms，${bin.ops.length} 个操作`,
      style: `height:${Math.max(3, (bin.ops.length / maxCount) * 100)}%`,
      onclick: () => {
        state.drill = { type: 'bin', index, lo: bin.lo, hi: bin.hi };
        renderDrill();
        $$('.hist-bar', root).forEach((b) => b.setAttribute('aria-pressed', 'false'));
        bar.setAttribute('aria-pressed', 'true');
        setTimelineActive(null);
      }
    });
    const tipTitle = `${fmt(bin.lo, 1)}–${fmt(bin.hi, 1)} ms`;
    const tipRows = [
      ['操作数', String(bin.ops.length)],
      ['区间属性', tail ? '长尾区间' : '主体区间']
    ];
    bar.addEventListener('pointerenter', (event) => showTooltip(event, tipTitle, tipRows, tail ? 'var(--blue-dark)' : 'var(--blue-light)'));
    bar.addEventListener('pointermove', moveTooltip);
    bar.addEventListener('pointerleave', hideTooltip);
    bar.addEventListener('focus', (event) => tipFromElement(event, tipTitle, tipRows));
    bar.addEventListener('blur', hideTooltip);
    bars.append(h('div', { class: 'hist-bar-wrap' }, bar));
  });

  const binTable = h('details', { class: 'bin-details' },
    h('summary', { text: '延迟分桶数据表（图表的表格等价视图）' }),
    h('div', { class: 'table-wrap' },
      h('table', {},
        h('thead', {}, h('tr', {}, h('th', { text: '区间 ms' }), h('th', { text: '操作数' }), h('th', { text: '属性' }), h('th', { text: '下钻' }))),
        h('tbody', {}, ...bins.map((bin, index) => h('tr', {},
          h('td', { class: 'mono', text: `${fmt(bin.lo, 1)}–${fmt(bin.hi, 1)}` }),
          h('td', { class: 'mono', text: String(bin.ops.length) }),
          h('td', { text: bin.hi > cut ? '长尾' : '主体' }),
          h('td', {}, h('button', {
            type: 'button',
            class: 'chip',
            onclick: () => {
              state.drill = { type: 'bin', index, lo: bin.lo, hi: bin.hi };
              renderHistogram();
              renderDrill();
              setTimelineActive(null);
            },
            text: '查看'
          }))
        )))
      )
    )
  );

  root.append(
    h('div', { style: 'display:flex;justify-content:space-between;gap:12px;align-items:center;margin-bottom:6px' },
      h('div', {}, h('h3', { style: 'margin:0', text: '延迟分布：点击右侧深色长尾柱' })),
      h('label', { class: 'check' },
        (() => {
          const checkbox = h('input', { type: 'checkbox' });
          checkbox.checked = state.tailOnly;
          checkbox.addEventListener('change', () => { state.tailOnly = checkbox.checked; renderTimeline(); });
          return checkbox;
        })(),
        '时间线仅显示 Top 10% 长尾'
      )
    ),
    bars,
    h('div', { class: 'hist-labels' },
      h('span', { text: '0 ms' }),
      h('span', { text: `长尾阈值 p90 ≈ ${fmt(cut, 1)} ms` }),
      h('span', { text: `${fmt(max, 1)} ms` })
    ),
    binTable
  );
}

function renderTimeline() {
  const root = $('#timeline');
  root.replaceChildren();
  const allOps = run().ops;
  const cut = run().metrics.tail.cut_ms;
  let ops = state.tailOnly ? allOps.filter((op) => op.total_ms >= cut - 1e-9) : allOps.slice();
  ops.sort((a, b) => b.total_ms - a.total_ms);
  const domain = Math.max(...allOps.map((op) => op.complete_ms));
  const pct = (value) => `${(value / domain) * 100}%`;

  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => h('span', {
    class: 'axis-tick',
    style: `left:${t * 100}%`,
    text: `${fmt(domain * t, 0)}`
  }));

  const scroll = h('div', { class: 'timeline-scroll' });
  scroll.append(
    h('div', { class: 'timeline-axis' },
      h('span', { text: '操作 / 批次' }),
      h('div', { class: 'axis-track' }, ...ticks)
    )
  );

  ops.forEach((op) => {
    const isActiveBatch = state.drill?.type === 'batch' && state.drill.batchId === op.batch_id;
    const row = h('button', {
      type: 'button',
      class: `tl-row ${isActiveBatch ? 'active' : ''}`,
      'aria-pressed': isActiveBatch,
      'data-batch': op.batch_id,
      'aria-label': `${op.id} ${KIND_NAME[op.kind]}，总延迟 ${fmt(op.total_ms)} ms，点击查看 ${op.batch_id} 全部操作`,
      onclick: () => {
        state.drill = { type: 'batch', batchId: op.batch_id };
        clearHistogramPressed();
        setTimelineActive(op.batch_id);
        renderDrill();
      }
    },
      h('span', { class: 'tl-name' },
        h('strong', { text: op.id }),
        h('span', { text: `${op.batch_id} · ${KIND_NAME[op.kind]}` })
      ),
      h('span', { class: 'tl-track', style: 'background-image:linear-gradient(to right, transparent 0, transparent calc(25% - 1px), var(--grid) calc(25% - 1px), var(--grid) 25%, transparent 25%);' },
        h('i', { class: 'tl-seg queue', style: `left:${pct(op.submitted_ms)};width:${pct(op.queue_ms)}` }),
        h('i', { class: `tl-seg service ${op.kind}`, style: `left:${pct(op.dispatched_ms)};width:${pct(op.service_ms)}` }),
        h('i', { class: 'tl-seg completion', style: `left:${pct(op.device_end_ms)}` }),
        h('span', {
          class: `tl-total ${op.complete_ms > domain * 0.84 ? 'flip' : ''}`,
          style: `left:${pct(op.complete_ms)}`,
          text: fmt(op.total_ms)
        })
      )
    );
    row.addEventListener('pointerenter', (event) => showTooltip(event, op.id, [
      ['类型', KIND_NAME[op.kind]],
      ['提交', `${fmt(op.submitted_ms, 2)} ms`],
      ['派发', `${fmt(op.dispatched_ms, 2)} ms`],
      ['设备完成', `${fmt(op.device_end_ms, 2)} ms`],
      ['总延迟', `${fmt(op.total_ms, 2)} ms`],
      ['排队 / 处理', `${fmt(op.queue_ms, 2)} / ${fmt(op.service_ms, 2)} ms`]
    ]));
    row.addEventListener('pointermove', moveTooltip);
    row.addEventListener('pointerleave', hideTooltip);
    row.addEventListener('focus', (event) => tipFromElement(event, op.id, [
      ['类型', KIND_NAME[op.kind]],
      ['总延迟', `${fmt(op.total_ms, 2)} ms`],
      ['批次', op.batch_id]
    ]));
    row.addEventListener('blur', hideTooltip);
    scroll.append(row);
  });

  root.append(
    h('div', { class: 'section-head' },
      h('div', {},
        h('h2', { text: '长尾时间线：每一段都可点击' }),
        h('p', { text: '灰段是提交后排队，彩色段是文件设备处理；点任意行查看同一批次。' })
      ),
      h('div', { class: 'legend' },
        h('span', {}, h('i', { class: 'swatch', style: 'background:var(--queue)' }), '排队'),
        h('span', {}, h('i', { class: 'swatch', style: 'background:var(--blue)' }), '顺序读'),
        h('span', {}, h('i', { class: 'swatch', style: 'background:var(--orange)' }), '随机写'),
        h('span', {}, h('i', { class: 'swatch', style: 'background:var(--aqua)' }), 'Flush')
      )
    ),
    scroll
  );
}

/* Drill-down panel ------------------------------------------------------- */

function phaseBar(op) {
  const total = Math.max(op.total_ms, 0.001);
  const color = op.kind === 'seq_read' ? 'var(--blue)' : op.kind === 'random_write' ? 'var(--orange)' : 'var(--aqua)';
  return h('div', { class: 'phase-cell' },
    h('div', { class: 'phase-line', title: `排队 ${fmt(op.queue_ms)} / 处理 ${fmt(op.service_ms)} / 完成 ${fmt(op.completion_phase_ms)} ms` },
      h('i', { class: 'q', style: `width:${(op.queue_ms / total) * 100}%` }),
      h('i', { class: 'd', style: `width:${(op.service_ms / total) * 100}%;background:${color}` }),
      h('i', { class: 'c', style: `width:${Math.max((op.completion_phase_ms / total) * 100, 1)}%` })
    )
  );
}

function opMetric(label, value, title) {
  return h('div', { class: 'op-metric', title: title || `${label}，单位 ms` },
    h('span', { text: label }),
    h('strong', { class: 'mono', text: value })
  );
}

function opTable(ops) {
  return h('ol', { class: 'op-list', 'aria-label': '同批操作明细' },
    ...ops.map((op) => h('li', { class: 'op-card' },
      h('div', { class: 'op-card-head' },
        h('span', { class: 'mono op-id', text: op.id }),
        h('span', {}, h('span', { class: 'kind-pill' }, h('i', { class: 'swatch', style: `background:${op.kind === 'seq_read' ? 'var(--blue)' : op.kind === 'random_write' ? 'var(--orange)' : 'var(--aqua)'}` }), KIND_NAME[op.kind])),
        h('strong', { class: 'op-total mono', title: '提交到完成的端到端延迟（ms）', text: `${fmt(op.total_ms, 2)} ms` })
      ),
      phaseBar(op),
      h('div', { class: 'op-metrics' },
        opMetric('提交', fmt(op.submitted_ms, 2)),
        opMetric('派发', fmt(op.dispatched_ms, 2)),
        opMetric('设备开始', fmt(op.device_start_ms ?? op.dispatched_ms, 2)),
        opMetric('设备结束', fmt(op.device_end_ms, 2)),
        opMetric('完成', fmt(op.complete_ms ?? op.completed_ms, 2)),
        opMetric('排队区间', fmt(op.queue_ms, 2)),
        opMetric('设备处理', fmt(op.service_ms, 2)),
        opMetric('局部性惩罚', fmt(op.locality_penalty_ms ?? 0, 2)),
        opMetric('完成回调', fmt(op.completion_phase_ms, 3)),
        opMetric('主机 IO', op.host_io_ms === null || op.host_io_ms === undefined ? '—' : fmt(op.host_io_ms, 3))
      )
    ))
  );
}

function renderDrill() {
  const root = $('#drill');
  root.replaceChildren();
  const currentRun = run();

  if (!state.drill) {
    root.append(h('div', { class: 'empty' }, '点击延迟柱或时间线中的任意长尾段，这里会显示该延迟区间及其同批操作。'));
    return;
  }

  if (state.drill.type === 'bin') {
    const histogram = currentHistogramBins();
    const matchedBin = Number.isInteger(state.drill.index)
      ? histogram.bins[state.drill.index]
      : histogram.bins.find((bin) =>
        Math.abs(bin.lo - state.drill.lo) < 0.001 && Math.abs(bin.hi - state.drill.hi) < 0.001
      );
    const lo = matchedBin?.lo ?? state.drill.lo;
    const hi = matchedBin?.hi ?? state.drill.hi;
    const matches = [...(matchedBin?.ops ?? [])].sort((a, b) => b.total_ms - a.total_ms);
    const batchIds = Array.from(new Set(matches.map((op) => op.batch_id)));
    root.append(
      h('div', { class: 'drill-head' },
        h('div', {},
          h('div', { class: 'eyebrow', text: '长尾区间下钻' }),
          h('div', { class: 'drill-title', text: `${fmt(lo, 1)}–${fmt(hi, 1)} ms` })
        ),
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': '关闭下钻', onclick: () => { state.drill = null; renderDrill(); }, text: '×' })
      ),
      h('p', { class: 'footnote', style: 'margin-top:0', text: `该段有 ${matches.length} 个操作，分布在 ${batchIds.length} 个批次。点批次 chip 可查看同批全部操作。` }),
      h('div', { class: 'chip-row' }, ...batchIds.map((id) => h('button', {
        class: 'chip',
        type: 'button',
        onclick: () => { state.drill = { type: 'batch', batchId: id }; clearHistogramPressed(); setTimelineActive(id); renderDrill(); },
        text: id
      }))),
      ...(matches.length ? [
        h('p', { class: 'bin-list-hint', text: '区间内长尾操作（点击任意一条查看整批）' }),
        h('div', { class: 'bin-op-list', 'aria-label': '区间内长尾操作' },
          ...matches.map((op) => h('button', {
            class: 'bin-op-row',
            type: 'button',
            onclick: () => { state.drill = { type: 'batch', batchId: op.batch_id }; clearHistogramPressed(); setTimelineActive(op.batch_id); renderDrill(); }
          },
            h('span', { class: 'mono', text: op.id }),
            h('span', { class: 'bin-batch mono', text: op.batch_id }),
            h('strong', { class: 'mono', text: `${fmt(op.total_ms, 2)} ms` })
          ))
        )
      ] : [
        h('div', { class: 'empty bin-empty', text: '这个直方图桶没有操作；柱高和 aria 标签中的操作数均为 0。请选择相邻柱或更深的蓝色长尾桶。' })
      ])
    );
    return;
  }

  const batchId = state.drill.batchId;
  const batch = currentRun.batches.find((b) => b.batch_id === batchId);
  const ops = currentRun.ops.filter((op) => op.batch_id === batchId).sort((a, b) => a.order - b.order);
  if (!batch) {
    root.append(h('div', { class: 'empty' }, `当前调度器结果中没有批次 ${batchId}。`));
    return;
  }

  root.append(
    h('div', { class: 'drill-head' },
      h('div', {},
        h('div', { class: 'eyebrow', text: '同批操作' }),
        h('div', { class: 'drill-title', text: batch.batch_id })
      ),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': '关闭下钻', onclick: () => { state.drill = null; renderDrill(); }, text: '×' })
    ),
    h('p', { style: 'color:var(--text-secondary);margin:0', text: `这批包含 ${batch.op_count} 个独立操作；所有时间均为同一虚拟块设备时钟。` }),
    h('div', { class: 'drill-kpis' },
      h('div', { class: 'drill-kpi' }, h('span', { text: '批次生命周期' }), h('strong', { text: `${fmt(batch.lifetime_ms, 1)} ms` })),
      h('div', { class: 'drill-kpi' }, h('span', { text: '最慢操作' }), h('strong', { text: `${fmt(batch.max_total_ms, 1)} ms` })),
      h('div', { class: 'drill-kpi' }, h('span', { text: '顺序吞吐' }), h('strong', { text: `${fmt(batch.seq_throughput_mib_s, 0)} MiB/s` })),
      h('div', { class: 'drill-kpi' }, h('span', { text: '排队 / 服务合计' }), h('strong', { text: `${fmt(batch.queue_ms_sum, 0)} / ${fmt(batch.service_ms_sum, 0)} ms` }))
    ),
    opTable(ops),
    h('p', { class: 'footnote', text: '主机 IO 列为真实 pread/pwrite/fsync 系统调用耗时，仅用于证明文件设备操作已执行；图中调度对照使用可复现的虚拟设备模型。' })
  );
}

/* Main render ------------------------------------------------------------ */

function renderAll() {
  renderMeta();
  renderControls();
  applyTheme();
  renderKpis();
  renderVerdict();
  renderTradeoffCard();
  renderComparisonCharts();
  renderHistogram();
  renderTimeline();
  renderDrill();
}

$('#schedulerSelect').addEventListener('change', (event) => {
  state.scheduler = event.target.value;
  renderAll();
});
$('#themeToggle').addEventListener('click', () => {
  const dark = document.documentElement.dataset.theme === 'dark' ||
    (!document.documentElement.dataset.theme && prefersDark());
  state.theme = dark ? 'light' : 'dark';
  try { localStorage.setItem('blocklab-theme', state.theme); } catch (_) { /* ignore */ }
  applyTheme();
});

initTheme();
const initialLongest = longestOperation(DATA.scenarios[0].runs.fifo.ops);
state.drill = { type: 'batch', batchId: initialLongest.batch_id };
renderAll();
