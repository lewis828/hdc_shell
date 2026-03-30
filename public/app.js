/* ===== HDC Shell Web — 前端逻辑 ===== */

// 全局状态
const State = {
  ws: null,
  devices: [],
  selectedDevice: null,
  logs: [],
  logFilterLevel: 'ALL',
  logFilterKeyword: '',
  logFilterTag: '',
  logViewMode: 'all',
  filterRules: [],
  isLogcatRunning: false,
  termHistory: [],
  termHistoryIdx: -1,
};

// ===== WebSocket =====
function ConnectWebSocket() {
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  State.ws = new WebSocket(`${protocol}//${location.host}`);

  State.ws.onopen = () => {
    SetWsStatus('connected', '已连接');
  };

  State.ws.onclose = () => {
    SetWsStatus('error', '已断开');
    ShowToast('WebSocket 连接已断开，5秒后重连...', 'warning');
    setTimeout(ConnectWebSocket, 5000);
  };

  State.ws.onerror = () => {
    SetWsStatus('error', '连接错误');
  };

  State.ws.onmessage = (e) => {
    let msg;
    try { msg = JSON.parse(e.data); } catch { return; }
    HandleWsMessage(msg);
  };
}

function WsSend(data) {
  if (State.ws && State.ws.readyState === WebSocket.OPEN) {
    State.ws.send(JSON.stringify(data));
  }
}

function HandleWsMessage(msg) {
  switch (msg.type) {
    case 'device_list':
      UpdateDeviceList(msg.devices);
      break;
    case 'device_connected':
      OnDeviceConnected(msg.device);
      break;
    case 'device_disconnected':
      OnDeviceDisconnected(msg.deviceId);
      break;
    case 'log':
      AppendLog(msg);
      break;
    case 'logcat_started':
      OnLogcatStarted();
      break;
    case 'logcat_stopped':
      OnLogcatStopped();
      break;
    case 'cmd_start':
      AppendTermBlock(msg.command, null);
      break;
    case 'cmd_output':
      AppendTermOutput(msg.output, msg.isError);
      break;
    case 'cmd_end':
      FinalizeTermBlock(msg.exitCode);
      break;
  }
}

// ===== WS 状态 =====
function SetWsStatus(state, text) {
  const dot = document.getElementById('wsStatus').querySelector('.ws-dot');
  const txt = document.getElementById('wsStatus').querySelector('.ws-text');
  dot.className = 'ws-dot ' + state;
  txt.textContent = text;
}

// ===== 设备列表 =====
function UpdateDeviceList(devices) {
  State.devices = devices || [];
  if (State.selectedDevice && !State.devices.some(d => d.id === State.selectedDevice)) {
    State.selectedDevice = null;
  }
  if (!State.selectedDevice && State.devices.length > 0) {
    State.selectedDevice = State.devices[0].id;
  }
  RenderDeviceList();
}

function RenderDeviceList() {
  const list = document.getElementById('deviceList');
  const count = document.getElementById('deviceCount');
  count.textContent = State.devices.length;

  if (State.devices.length === 0) {
    list.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">
          <svg viewBox="0 0 64 64" fill="none"><path d="M32 8C18.745 8 8 18.745 8 32s10.745 24 24 24 24-10.745 24-24S45.255 8 32 8z" fill="currentColor" opacity="0.08"/><path d="M22 26h4v16h-4zM38 26h4v16h-4z" fill="currentColor" opacity="0.3"/><path d="M26 34h12" stroke="currentColor" stroke-width="3" stroke-linecap="round" opacity="0.3"/></svg>
        </div>
        <p>未检测到设备</p>
        <small>请通过 USB 或 WiFi 连接鸿蒙设备</small>
      </div>`;
    return;
  }

  list.innerHTML = State.devices.map(d => {
    const isSelected = State.selectedDevice === d.id;
    const statusClass = GetStatusClass(d.status);
    return `
      <div class="device-item ${isSelected ? 'selected' : ''}" data-id="${EscAttr(d.id)}" onclick="SelectDevice('${EscAttr(d.id)}')">
        <div class="device-status-dot ${statusClass}"></div>
        <div class="device-item-content">
          <div class="device-item-id">${Esc(d.id)}</div>
          <div class="device-item-meta">${Esc(d.status)} ${d.type ? '· ' + Esc(d.type) : ''}</div>
        </div>
      </div>`;
  }).join('');
}

function GetStatusClass(status) {
  if (!status) return 'unknown';
  const s = String(status).toLowerCase();
  if (s === 'connected' || s === 'online' || s === '连接中') return 'online';
  if (s === 'offline' || s === 'unauthorized') return 'offline';
  return 'unknown';
}

function SelectDevice(id) {
  State.selectedDevice = id;
  RenderDeviceList();
  ShowToast(`当前设备：${id}`, 'info');
}

function OnDeviceConnected(device) {
  ShowToast(`设备接入: ${device.id}`, 'success');
}

function OnDeviceDisconnected(deviceId) {
  ShowToast(`设备断开: ${deviceId}`, 'warning');
  if (State.selectedDevice === deviceId) {
    State.selectedDevice = null;
  }
}

// ===== Logcat =====
function AppendLog(log) {
  State.logs.push(log);
  if (State.logs.length > 5000) State.logs.shift();

  const placeholder = document.getElementById('logPlaceholder');
  placeholder.classList.add('hidden');

  const line = CreateLogLine(log);
  const container = document.getElementById('logOutput');
  container.appendChild(line);

  ApplyLogFilter(line, log);

  const matchedNames = GetMatchingRuleNames(log);
  if (State.logViewMode === 'filtered' && matchedNames.length > 0) {
    document.getElementById('filteredPlaceholder').classList.add('hidden');
    const filteredLine = CreateFilteredLogLine(log, matchedNames);
    document.getElementById('logOutputFiltered').appendChild(filteredLine);
    if (document.getElementById('autoScroll').checked) {
      document.getElementById('logOutputFiltered').scrollTop = document.getElementById('logOutputFiltered').scrollHeight;
    }
  }

  document.getElementById('logCount').textContent = State.logs.length;

  if (document.getElementById('autoScroll').checked) {
    container.scrollTop = container.scrollHeight;
  }
}

function CreateLogLine(log) {
  const div = document.createElement('div');
  div.className = `log-line level-${log.level || 'I'}`;
  div.dataset.level = log.level || 'I';
  div.dataset.tag = (log.tag || '').toLowerCase();
  div.dataset.msg = (log.message || log.raw || '').toLowerCase();

  const msgHtml = HighlightKeyword(Esc(log.message || log.raw || ''), State.logFilterKeyword);

  div.innerHTML = `
    <span class="log-time">${Esc(log.time || '')}</span>
    <span class="log-level">${Esc(log.level || 'I')}</span>
    <span class="log-tag" title="${EscAttr(log.tag || '')}">${Esc(log.tag || '')}</span>
    <span class="log-msg">${msgHtml}</span>`;
  return div;
}

function HighlightKeyword(text, keyword) {
  if (!keyword) return text;
  const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return text.replace(new RegExp(escaped, 'gi'), m => `<span class="highlight">${m}</span>`);
}

function ApplyLogFilter(line, log) {
  const levelOk = State.logFilterLevel === 'ALL' || (log.level || 'I') === State.logFilterLevel;
  const keyOk = !State.logFilterKeyword || (log.message || log.raw || '').toLowerCase().includes(State.logFilterKeyword.toLowerCase());
  const tagOk = !State.logFilterTag || (log.tag || '').toLowerCase().includes(State.logFilterTag.toLowerCase());
  line.classList.toggle('hidden', !(levelOk && keyOk && tagOk));
}

function ApplyAllFilters() {
  document.querySelectorAll('#logOutput .log-line').forEach((line, i) => {
    const log = State.logs[i];
    if (log) ApplyLogFilter(line, log);
  });
}

// ===== 筛选日志：规则匹配 =====
function GetMatchingRuleNames(log) {
  const text = (log.message || log.raw || '').toLowerCase();
  const tag = (log.tag || '').toLowerCase();
  const raw = (log.raw || text).toLowerCase();
  const names = [];
  State.filterRules.forEach(rule => {
    if (!rule.keyword || !rule.keyword.trim()) return;
    const kw = rule.keyword.trim().toLowerCase();
    if (!text.includes(kw) && !raw.includes(kw)) return;
    if (rule.filterContent && rule.filterContent.trim()) {
      const fc = rule.filterContent.trim().toLowerCase();
      if (!text.includes(fc) && !raw.includes(fc) && !tag.includes(fc)) return;
    }
    names.push(rule.name && rule.name.trim() ? rule.name.trim() : rule.keyword);
  });
  return names;
}

function CreateFilteredLogLine(log, matchedNames) {
  const div = document.createElement('div');
  div.className = `log-line level-${log.level || 'I'}`;
  const msgHtml = HighlightKeyword(Esc(log.message || log.raw || ''), State.logFilterKeyword);
  const namesHtml = matchedNames.map(n => `<span class="log-func-name" title="${EscAttr(n)}">${Esc(n)}</span>`).join('');
  div.innerHTML = `
    ${namesHtml}
    <span class="log-time">${Esc(log.time || '')}</span>
    <span class="log-level">${Esc(log.level || 'I')}</span>
    <span class="log-tag" title="${EscAttr(log.tag || '')}">${Esc(log.tag || '')}</span>
    <span class="log-msg">${msgHtml}</span>`;
  return div;
}

function RefreshFilteredLogs() {
  const out = document.getElementById('logOutputFiltered');
  const placeholder = document.getElementById('filteredPlaceholder');
  out.innerHTML = '';
  if (State.filterRules.length === 0) {
    placeholder.classList.remove('hidden');
    placeholder.querySelector('p').textContent = '添加筛选规则后，此处仅显示包含「日志关键词」的日志，并标明功能名称';
    out.style.display = 'none';
    placeholder.style.display = 'flex';
    return;
  }
  let count = 0;
  State.logs.forEach(log => {
    const names = GetMatchingRuleNames(log);
    if (names.length > 0) {
      count++;
      placeholder.classList.add('hidden');
      out.appendChild(CreateFilteredLogLine(log, names));
    }
  });
  if (count === 0) {
    placeholder.classList.remove('hidden');
    placeholder.querySelector('p').textContent = '暂无匹配日志，请确认规则关键词或等待新日志';
    out.style.display = 'none';
    placeholder.style.display = 'flex';
  } else {
    out.style.display = 'block';
    placeholder.style.display = 'none';
  }
}

function SwitchLogView(mode) {
  State.logViewMode = mode;
  document.querySelectorAll('.log-view-tab').forEach(t => t.classList.toggle('active', t.dataset.logView === mode));
  const panel = document.getElementById('filterRulesPanel');
  const allOut = document.getElementById('logOutput');
  const filteredOut = document.getElementById('logOutputFiltered');
  const filteredPlaceholder = document.getElementById('filteredPlaceholder');
  const mainPlaceholder = document.getElementById('logPlaceholder');

  if (mode === 'filtered') {
    panel.style.display = 'block';
    allOut.style.display = 'none';
    mainPlaceholder.style.display = 'none';
    RefreshFilteredLogs();
  } else {
    panel.style.display = 'none';
    allOut.style.display = 'block';
    filteredOut.style.display = 'none';
    filteredPlaceholder.style.display = 'none';
    if (State.logs.length === 0) mainPlaceholder.style.display = 'flex';
    else mainPlaceholder.style.display = 'none';
  }
}

function AddFilterRule(name, keyword, filterContent) {
  if (!keyword || !keyword.trim()) {
    ShowToast('请填写日志关键词', 'warning');
    return;
  }
  State.filterRules.push({
    id: Date.now() + '_' + Math.random().toString(36).slice(2),
    name: (name || '').trim(),
    keyword: keyword.trim(),
    filterContent: (filterContent || '').trim(),
  });
  RenderFilterRulesTable();
  if (State.logViewMode === 'filtered') RefreshFilteredLogs();
  ShowToast('规则已添加', 'success');
}

function RemoveFilterRule(id) {
  State.filterRules = State.filterRules.filter(r => r.id !== id);
  RenderFilterRulesTable();
  if (State.logViewMode === 'filtered') RefreshFilteredLogs();
}

function RenderFilterRulesTable() {
  const tbody = document.getElementById('filterRulesBody');
  if (!tbody) return;
  if (State.filterRules.length === 0) {
    tbody.innerHTML = '<tr><td colspan="4" class="filter-rules-empty">暂无规则，请添加</td></tr>';
    return;
  }
  tbody.innerHTML = State.filterRules.map(r => `
    <tr>
      <td>${Esc(r.name || '—')}</td>
      <td>${Esc(r.keyword)}</td>
      <td>${Esc(r.filterContent || '—')}</td>
      <td><button type="button" class="btn-remove-rule" data-rule-id="${EscAttr(r.id)}">删除</button></td>
    </tr>`).join('');
}

function OpenRuleModal() {
  document.getElementById('ruleModalOverlay').classList.add('is-open');
  document.getElementById('ruleModalOverlay').setAttribute('aria-hidden', 'false');
  RenderFilterRulesTable();
}

function CloseRuleModal() {
  document.getElementById('ruleModalOverlay').classList.remove('is-open');
  document.getElementById('ruleModalOverlay').setAttribute('aria-hidden', 'true');
}

function ExportFilterRules() {
  const data = State.filterRules.map(r => ({
    name: r.name || '',
    keyword: r.keyword || '',
    filterContent: r.filterContent || '',
  }));
  const json = JSON.stringify(data, null, 2);
  const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `hdc_filter_rules_${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
  ShowToast('规则已导出', 'success');
}

function ImportFilterRules(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const raw = reader.result;
      const data = JSON.parse(raw);
      const list = Array.isArray(data) ? data : [data];
      const merged = list.map((item, i) => ({
        id: Date.now() + '_' + i + '_' + Math.random().toString(36).slice(2),
        name: String(item.name ?? '').trim(),
        keyword: String(item.keyword ?? '').trim(),
        filterContent: String(item.filterContent ?? '').trim(),
      })).filter(r => r.keyword);
      State.filterRules = merged;
      RenderFilterRulesTable();
      if (State.logViewMode === 'filtered') RefreshFilteredLogs();
      ShowToast(`已导入 ${merged.length} 条规则`, 'success');
    } catch (e) {
      ShowToast('导入失败，请使用导出的 JSON 格式', 'error');
    }
  };
  reader.readAsText(file, 'UTF-8');
}

// ===== 安装 HAP 包浮层 =====
function OpenHapModal() {
  document.getElementById('hapModalOverlay').classList.add('is-open');
  document.getElementById('hapModalOverlay').setAttribute('aria-hidden', 'false');
  document.getElementById('hapDropContent').style.display = 'flex';
  document.getElementById('hapDropLoading').style.display = 'none';
  document.getElementById('hapResult').style.display = 'none';
  document.getElementById('hapFileInput').value = '';
}

function CloseHapModal() {
  document.getElementById('hapModalOverlay').classList.remove('is-open');
  document.getElementById('hapModalOverlay').setAttribute('aria-hidden', 'true');
}

function InstallHapFile(file) {
  if (!RequireSelectedDevice('安装 HAP 包')) return;
  if (!file || (!file.name.toLowerCase().endsWith('.hap') && file.type !== 'application/octet-stream')) {
    ShowToast('请选择 .hap 包文件', 'warning');
    return;
  }
  const dropContent = document.getElementById('hapDropContent');
  const dropLoading = document.getElementById('hapDropLoading');
  const resultEl = document.getElementById('hapResult');
  const resultOutput = document.getElementById('hapResultOutput');
  dropContent.style.display = 'none';
  dropLoading.style.display = 'flex';
  resultEl.style.display = 'none';

  const form = new FormData();
  form.append('hap', file);
  if (State.selectedDevice) form.append('deviceId', State.selectedDevice);

  const apiUrl = (typeof location !== 'undefined' && location.origin) ? location.origin + '/api/install-hap' : '/api/install-hap';
  fetch(apiUrl, { method: 'POST', body: form })
    .then(res => res.text())
    .then(text => {
      let data;
      if (text.trim().startsWith('<')) {
        data = { success: false, error: '服务返回了非 JSON 响应，请确认服务已启动且端口正确。', output: text.slice(0, 200) + '…' };
      } else {
        try {
          data = JSON.parse(text);
        } catch (_) {
          data = { success: false, error: '响应解析失败', output: text.slice(0, 500) };
        }
      }
      dropLoading.style.display = 'none';
      dropContent.style.display = 'flex';
      resultEl.style.display = 'block';
      resultEl.classList.remove('success', 'error');
      resultEl.classList.add(data.success ? 'success' : 'error');
      resultOutput.textContent = data.output || data.error || (data.success ? '安装完成' : '安装失败');
      if (data.success) ShowToast('HAP 安装完成', 'success');
      else ShowToast(data.error || '安装失败', 'error');
    })
    .catch(err => {
      dropLoading.style.display = 'none';
      dropContent.style.display = 'flex';
      resultEl.style.display = 'block';
      resultEl.classList.remove('success');
      resultEl.classList.add('error');
      const msg = err.message || '请求失败';
      const hint = typeof location !== 'undefined' && location.protocol === 'file:' ? '\n\n请通过 http://localhost:9999 打开页面，不要直接打开本地 HTML 文件。' : '\n\n请确认本机已运行 npm start 且端口为 9999。';
      resultOutput.textContent = msg + hint;
      ShowToast('安装请求失败：' + msg, 'error');
    });
}

function FetchForegroundAppPackage() {
  const params = new URLSearchParams();
  if (State.selectedDevice) params.set('deviceId', State.selectedDevice);
  const suffix = params.toString() ? `?${params.toString()}` : '';
  return fetch(`/api/foreground-app${suffix}`)
    .then(res => res.json())
    .then(data => {
      if (data.success && data.packageName) return data.packageName;
      throw new Error(data.error || '未获取到前台包名');
    });
}

function GetForegroundAppPackage() {
  if (!RequireSelectedDevice('获取前台包名')) return;
  SwitchTab('terminal');
  AppendTermBlock('获取当前活跃app包名');

  fetch('/api/foreground-app' + (State.selectedDevice ? `?deviceId=${encodeURIComponent(State.selectedDevice)}` : ''))
    .then(res => res.json())
    .then(data => {
      if (!data.success || !data.packageName) {
        const raw = data.raw ? `\n---- raw ----\n${data.raw}\n------------\n` : '';
        throw new Error((data.error || '未获取到前台包名') + raw);
      }
      AppendTermOutput(`${data.packageName}\n`, false);
      FinalizeTermBlock(0);
      ShowToast(`前台包名：${data.packageName}`, 'success');
    })
    .catch(err => {
      AppendTermOutput(`${err.message || '请求失败'}\n`, true);
      FinalizeTermBlock(1);
      ShowToast('获取前台包名失败', 'error');
    });
}

function FillForegroundPackageToFilter() {
  if (!RequireSelectedDevice('获取当前包名日志')) return;
  FetchForegroundAppPackage()
    .then(packageName => {
      const filterInput = document.getElementById('filterKeyword');
      filterInput.value = packageName;
      State.logFilterKeyword = packageName;
      document.getElementById('clearFilter').style.display = 'flex';
      ApplyAllFilters();
      ShowToast(`已按包名筛选：${packageName}`, 'success');
    })
    .catch(err => {
      ShowToast(err.message || '获取前台包名失败', 'error');
    });
}

function UpdateFileConfigHint(text, type = 'info') {
  const hint = document.getElementById('hdcPathHint');
  if (!hint) return;
  hint.textContent = text || '';
  if (type === 'error') {
    hint.style.color = 'var(--red)';
  } else if (type === 'success') {
    hint.style.color = 'var(--green)';
  } else {
    hint.style.color = 'var(--text-muted)';
  }
}

function LoadFileConfig() {
  UpdateFileConfigHint('正在读取配置...');
  fetch('/api/config/file')
    .then(res => res.text())
    .then(data => {
      if (String(data).trim().startsWith('<')) {
        throw new Error('服务返回了 HTML，请确认页面和后端来自同一服务地址');
      }
      let json;
      try { json = JSON.parse(data); } catch (_) { throw new Error('配置接口返回非 JSON'); }
      if (!json.success) throw new Error(json.error || '读取失败');
      const input = document.getElementById('hdcPathInput');
      input.value = json.hdcPath || '';
      if (json.hdcPath) {
        UpdateFileConfigHint(`当前路径：${json.hdcPath}`, 'info');
      } else if (json.bundledExists) {
        UpdateFileConfigHint(`当前为默认（包内）：${json.effectiveHdcPath || json.bundledHdcPath}`, 'info');
      } else {
        UpdateFileConfigHint('当前为默认：系统 PATH 中的 hdc', 'info');
      }
    })
    .catch(err => {
      UpdateFileConfigHint(`读取失败：${err.message || '未知错误'}`, 'error');
    });
}

function SaveFileConfig() {
  const input = document.getElementById('hdcPathInput');
  const hdcPath = (input.value || '').trim();
  UpdateFileConfigHint('正在保存配置...');
  fetch('/api/config/file', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ hdcPath }),
  })
    .then(res => res.text())
    .then(data => {
      if (String(data).trim().startsWith('<')) {
        throw new Error('服务返回了 HTML，请确认页面和后端来自同一服务地址');
      }
      let json;
      try { json = JSON.parse(data); } catch (_) { throw new Error('配置接口返回非 JSON'); }
      if (!json.success) throw new Error(json.error || '保存失败');
      const eff = json.effectiveHdcPath || 'hdc';
      UpdateFileConfigHint(json.hdcPath ? `已保存：${json.hdcPath}` : `已清空自定义路径，当前生效：${eff}`, 'success');
      ShowToast('HDC 路径配置已保存', 'success');
    })
    .catch(err => {
      UpdateFileConfigHint(`保存失败：${err.message || '未知错误'}`, 'error');
      ShowToast('HDC 路径保存失败', 'error');
    });
}

function ExportHdcBundle() {
  UpdateFileConfigHint('正在打包 hdc.exe 与 libusb_shared.dll...');
  const apiUrl = `${(typeof location !== 'undefined' && location.origin) ? location.origin : ''}/api/config/export-hdc-bundle`;
  fetch(apiUrl)
    .then(async res => {
      const buf = await res.arrayBuffer();
      const ct = (res.headers.get('Content-Type') || '').toLowerCase();
      if (!res.ok) {
        let msg = `请求失败 (${res.status})`;
        try {
          const j = JSON.parse(new TextDecoder().decode(buf));
          if (j && j.error) msg = j.error;
        } catch (_) {}
        throw new Error(msg);
      }
      if (!ct.includes('zip')) {
        let msg = '服务器未返回 zip 文件';
        try {
          const j = JSON.parse(new TextDecoder().decode(buf));
          if (j && j.error) msg = j.error;
        } catch (_) {}
        throw new Error(msg);
      }
      return new Blob([buf], { type: 'application/zip' });
    })
    .then(blob => {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `hdc-bundle-export-${new Date().toISOString().slice(0, 10)}.zip`;
      a.click();
      URL.revokeObjectURL(url);
      UpdateFileConfigHint('已下载 zip（内含 hdc.exe 与 libusb_shared.dll）', 'success');
      ShowToast('导出完成', 'success');
    })
    .catch(err => {
      UpdateFileConfigHint(`导出失败：${err.message || err}`, 'error');
      ShowToast(err.message || '导出失败', 'error');
    });
}

function GetHdcVersion() {
  UpdateFileConfigHint('正在获取 HDC 版本...');
  fetch('/api/config/hdc-version')
    .then(res => res.text())
    .then(data => {
      if (String(data).trim().startsWith('<')) {
        throw new Error('服务返回了 HTML，请确认页面和后端来自同一服务地址');
      }
      let json;
      try { json = JSON.parse(data); } catch (_) { throw new Error('版本接口返回非 JSON'); }
      if (!json.success) throw new Error(json.error || '获取失败');
      UpdateFileConfigHint(`HDC 版本：${json.output}`, 'success');
      ShowToast('已获取 HDC 版本', 'success');
    })
    .catch(err => {
      UpdateFileConfigHint(`获取 HDC 版本失败：${err.message || '未知错误'}`, 'error');
      ShowToast('获取 HDC 版本失败', 'error');
    });
}

function OnLogcatStarted() {
  State.isLogcatRunning = true;
  document.getElementById('btnStartLogcat').disabled = true;
  document.getElementById('btnStopLogcat').disabled = false;
  document.getElementById('logPlaceholder').classList.add('hidden');
  ShowToast('日志抓取已启动', 'success');
}

function RequireSelectedDevice(actionName) {
  if (State.selectedDevice) return true;
  ShowToast(`${actionName}前请先在「已连接设备」中选择设备`, 'warning');
  return false;
}

function OnLogcatStopped() {
  State.isLogcatRunning = false;
  document.getElementById('btnStartLogcat').disabled = false;
  document.getElementById('btnStopLogcat').disabled = true;
  ShowToast('日志抓取已停止', 'info');
}

// ===== Terminal =====
let currentTermBlock = null;

function AppendTermBlock(command) {
  const output = document.getElementById('terminalOutput');
  const block = document.createElement('div');
  block.className = 'term-block';
  block.innerHTML = `
    <div class="term-cmd"><span class="term-prompt">hdc</span> ${Esc(command)}</div>
    <div class="term-result" id="termResult_${Date.now()}"></div>`;
  output.appendChild(block);
  currentTermBlock = block.querySelector('.term-result');
  output.scrollTop = output.scrollHeight;
}

function AppendTermOutput(text, isError) {
  if (!currentTermBlock) return;
  const span = document.createElement('span');
  span.className = isError ? 'error' : '';
  span.textContent = text;
  currentTermBlock.appendChild(span);
  currentTermBlock.closest('.terminal-output').scrollTop = 999999;
}

function FinalizeTermBlock(exitCode) {
  if (!currentTermBlock) return;
  if (exitCode !== 0) {
    const hint = document.createElement('div');
    hint.style.cssText = 'color:var(--text-muted);font-size:11px;margin-top:4px;';
    hint.textContent = `进程退出码: ${exitCode}`;
    currentTermBlock.after(hint);
  }
  const divider = document.createElement('div');
  divider.className = 'term-divider';
  currentTermBlock.after(divider);
  currentTermBlock = null;
}

// ===== Tab 切换 =====
function SwitchTab(tabName) {
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.tab === tabName));
  document.querySelectorAll('.tab-panel').forEach(p => p.classList.toggle('active', p.id === `panel-${tabName}`));
}

// ===== Toast 通知 =====
function ShowToast(message, type = 'info') {
  const icons = {
    success: `<svg class="toast-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M22 11.08V12a10 10 0 11-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>`,
    error: `<svg class="toast-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>`,
    info: `<svg class="toast-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>`,
    warning: `<svg class="toast-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>`,
  };

  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.innerHTML = `${icons[type] || ''}<span>${Esc(message)}</span>`;
  document.getElementById('toastContainer').appendChild(toast);

  setTimeout(() => {
    toast.classList.add('toast-fade');
    setTimeout(() => toast.remove(), 300);
  }, 3500);
}

// ===== 工具函数 =====
function Esc(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function EscAttr(str) {
  return String(str || '').replace(/'/g, "\\'").replace(/"/g, '&quot;');
}

// ===== 事件绑定 =====
document.addEventListener('DOMContentLoaded', () => {
  ConnectWebSocket();

  // Tab 切换
  document.querySelectorAll('.tab').forEach(tab => {
    tab.addEventListener('click', () => SwitchTab(tab.dataset.tab));
  });

  // 日志视图：全部 / 筛选
  document.querySelectorAll('.log-view-tab').forEach(tab => {
    tab.addEventListener('click', () => SwitchLogView(tab.dataset.logView));
  });

  // 打开筛选规则浮窗
  document.getElementById('btnOpenRuleModal').addEventListener('click', OpenRuleModal);

  // 关闭浮窗：关闭按钮 + 点击遮罩
  document.getElementById('btnCloseRuleModal').addEventListener('click', CloseRuleModal);
  document.getElementById('ruleModalOverlay').addEventListener('click', (e) => {
    if (e.target.id === 'ruleModalOverlay') CloseRuleModal();
  });

  // 浮窗内添加规则
  document.getElementById('btnAddRule').addEventListener('click', () => {
    const name = document.getElementById('ruleName').value;
    const keyword = document.getElementById('ruleKeyword').value;
    const filterContent = document.getElementById('ruleFilterContent').value;
    AddFilterRule(name, keyword, filterContent);
    document.getElementById('ruleName').value = '';
    document.getElementById('ruleKeyword').value = '';
    document.getElementById('ruleFilterContent').value = '';
  });

  // 删除筛选规则（委托，浮窗内表格）
  document.getElementById('filterRulesBody').addEventListener('click', (e) => {
    const btn = e.target.closest('.btn-remove-rule');
    if (btn && btn.dataset.ruleId) RemoveFilterRule(btn.dataset.ruleId);
  });

  // 导出 / 导入规则
  document.getElementById('btnExportRules').addEventListener('click', ExportFilterRules);
  document.getElementById('btnImportRules').addEventListener('click', () => document.getElementById('inputImportRules').click());
  document.getElementById('inputImportRules').addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (file) ImportFilterRules(file);
    e.target.value = '';
  });

  // 安装 HAP 包浮层
  document.getElementById('btnInstallHap').addEventListener('click', OpenHapModal);
  document.getElementById('btnCloseHapModal').addEventListener('click', CloseHapModal);
  document.getElementById('hapModalOverlay').addEventListener('click', (e) => {
    if (e.target.id === 'hapModalOverlay') CloseHapModal();
  });
  const hapDropZone = document.getElementById('hapDropZone');
  const hapFileInput = document.getElementById('hapFileInput');
  hapDropZone.addEventListener('click', (e) => {
    if (e.target === hapDropZone || e.target.closest('.hap-drop-content')) hapFileInput.click();
  });
  hapDropZone.addEventListener('dragover', (e) => { e.preventDefault(); e.stopPropagation(); hapDropZone.classList.add('drag-over'); });
  hapDropZone.addEventListener('dragleave', (e) => { e.preventDefault(); e.stopPropagation(); hapDropZone.classList.remove('drag-over'); });
  hapDropZone.addEventListener('drop', (e) => {
    e.preventDefault();
    e.stopPropagation();
    hapDropZone.classList.remove('drag-over');
    const file = e.dataTransfer.files && e.dataTransfer.files[0];
    if (file) InstallHapFile(file);
  });
  hapFileInput.addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (file) InstallHapFile(file);
    e.target.value = '';
  });

  // 获取当前活跃 app 包名
  document.getElementById('btnGetForegroundApp').addEventListener('click', GetForegroundAppPackage);

  // 主题切换
  document.getElementById('themeToggle').addEventListener('click', () => {
    document.body.classList.toggle('theme-dark');
    document.body.classList.toggle('theme-light');
  });

  // 开始 logcat
  document.getElementById('btnStartLogcat').addEventListener('click', () => {
    if (!RequireSelectedDevice('开始抓取日志')) return;
    WsSend({ type: 'start_logcat', deviceId: State.selectedDevice, filter: '' });
  });

  // 停止 logcat
  document.getElementById('btnStopLogcat').addEventListener('click', () => {
    WsSend({ type: 'stop_logcat' });
  });

  // 清空日志
  document.getElementById('btnClearLog').addEventListener('click', () => {
    State.logs = [];
    document.getElementById('logOutput').innerHTML = '';
    document.getElementById('logOutputFiltered').innerHTML = '';
    document.getElementById('logCount').textContent = '0';
    document.getElementById('logPlaceholder').classList.remove('hidden');
    document.getElementById('filteredPlaceholder').classList.remove('hidden');
    document.getElementById('filteredPlaceholder').style.display = 'flex';
    document.getElementById('logOutputFiltered').style.display = 'none';
    if (State.logViewMode === 'filtered') RefreshFilteredLogs();
  });

  // 导出日志
  document.getElementById('btnExportLog').addEventListener('click', () => {
    const content = State.logs.map(l => l.raw || `${l.time} ${l.level}/${l.tag}: ${l.message}`).join('\n');
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `hilog_${new Date().toISOString().replace(/[:.]/g, '-')}.txt`;
    a.click();
    URL.revokeObjectURL(url);
    ShowToast(`已导出 ${State.logs.length} 条日志`, 'success');
  });

  // 关键词筛选
  const filterKeyword = document.getElementById('filterKeyword');
  filterKeyword.addEventListener('input', () => {
    State.logFilterKeyword = filterKeyword.value.trim();
    document.getElementById('clearFilter').style.display = State.logFilterKeyword ? 'flex' : 'none';
    ApplyAllFilters();
  });

  document.getElementById('clearFilter').addEventListener('click', () => {
    filterKeyword.value = '';
    State.logFilterKeyword = '';
    document.getElementById('clearFilter').style.display = 'none';
    ApplyAllFilters();
  });

  // Tag 筛选
  document.getElementById('filterTag').addEventListener('input', (e) => {
    State.logFilterTag = e.target.value.trim();
    ApplyAllFilters();
  });

  // 获取当前包名日志：自动填入关键词筛选框
  document.getElementById('btnFillForegroundFilter').addEventListener('click', FillForegroundPackageToFilter);

  // 文件配置：读取/保存 HDC 路径
  document.getElementById('btnSaveHdcPath').addEventListener('click', SaveFileConfig);
  document.getElementById('btnReloadHdcPath').addEventListener('click', LoadFileConfig);
  document.getElementById('btnGetHdcVersion').addEventListener('click', GetHdcVersion);
  document.getElementById('btnExportHdcBundle').addEventListener('click', ExportHdcBundle);
  LoadFileConfig();

  // 日志级别筛选
  document.querySelectorAll('.level-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.level-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      State.logFilterLevel = btn.dataset.level;
      ApplyAllFilters();
    });
  });

  // 终端输入
  const termInput = document.getElementById('terminalInput');
  document.getElementById('btnRunCmd').addEventListener('click', () => RunTerminalCmd());
  termInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      RunTerminalCmd();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (State.termHistoryIdx < State.termHistory.length - 1) {
        State.termHistoryIdx++;
        termInput.value = State.termHistory[State.termHistoryIdx];
      }
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (State.termHistoryIdx > 0) {
        State.termHistoryIdx--;
        termInput.value = State.termHistory[State.termHistoryIdx];
      } else {
        State.termHistoryIdx = -1;
        termInput.value = '';
      }
    }
  });

  // 快捷命令
  document.querySelectorAll('.quick-btn[data-cmd]').forEach(btn => {
    btn.addEventListener('click', () => {
      const cmd = btn.dataset.cmd;
      const isDeviceNeutral = /^list\s+targets$/i.test((cmd || '').trim());
      if (!isDeviceNeutral && !RequireSelectedDevice('执行快捷操作')) return;
      SwitchTab('terminal');
      document.getElementById('terminalInput').value = cmd;
      RunTerminalCmd();
    });
  });
});

function RunTerminalCmd() {
  const input = document.getElementById('terminalInput');
  const cmd = input.value.trim();
  if (!cmd) return;

  State.termHistory.unshift(cmd);
  if (State.termHistory.length > 50) State.termHistory.pop();
  State.termHistoryIdx = -1;
  input.value = '';

  WsSend({ type: 'exec_command', command: cmd, deviceId: State.selectedDevice || '' });
}
