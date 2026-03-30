const express = require('express');
const { WebSocketServer } = require('ws');
const { spawn, exec } = require('child_process');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');
const multer = require('multer');
const archiver = require('archiver');

const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ server });

wss.on('error', (err) => {
  // server.listen 失败时 ws 也会抛同样错误，避免未处理异常导致进程退出
  if (err && err.code === 'EADDRINUSE') return;
  console.error('[WS] 错误:', err && err.message ? err.message : err);
});

const isPackaged = Boolean(process.pkg);

function ResolveConfigDir() {
  const fromEnv = (process.env.HDC_CONFIG_DIR || process.env.HDC_RUNTIME_DIR || '').trim();
  if (fromEnv) return path.resolve(fromEnv);
  if (isPackaged) return path.dirname(process.execPath);
  return __dirname;
}

function ResolveBundleDir() {
  const fromEnv = (process.env.HDC_BUNDLE_DIR || '').trim();
  if (fromEnv) return path.resolve(fromEnv);
  if (isPackaged) return path.join(path.dirname(process.execPath), 'hdc-bundle');
  return path.join(__dirname, 'hdc-bundle');
}

const configDir = ResolveConfigDir();
const bundleDir = ResolveBundleDir();
const runtimeDir = configDir;

const defaultStaticDir = path.join(__dirname, 'public');
const externalStaticDir = path.join(runtimeDir, 'public');
const staticDir = fs.existsSync(externalStaticDir) ? externalStaticDir : defaultStaticDir;

app.use(express.static(staticDir));
app.use(express.json());

app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', req.headers.origin || '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.sendStatus(200);
  next();
});

const uploadDir = path.join(os.tmpdir(), 'hdc_hap_upload');
if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });
const hdcConfigFilePath = path.join(configDir, 'hdc.config.json');
const bundledHdcFileName = process.platform === 'win32' ? 'hdc.exe' : 'hdc';
const bundledHdcPath = path.join(bundleDir, bundledHdcFileName);
const bundledLibusbName = 'libusb_shared.dll';
const bundledLibusbPath = path.join(bundleDir, bundledLibusbName);
const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, uploadDir),
    filename: (req, file, cb) => cb(null, `install_${Date.now()}_${Math.random().toString(36).slice(2)}.hap`),
  }),
  limits: { fileSize: 10 * 1024 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const mime = (file.mimetype || '').toLowerCase();
    if (ext === '.hap' || mime === 'application/octet-stream' || !mime) {
      cb(null, true);
    } else {
      cb(new Error('仅支持 .hap 包'));
    }
  },
});

let hdcPath = '';

function ResolveSystemHdcPath() {
  const candidates = process.platform === 'win32'
    ? ['hdc.exe', 'hdc.cmd', 'hdc.bat', 'hdc']
    : ['hdc'];

  const envPath = process.env.PATH || '';
  const dirs = envPath.split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const name of candidates) {
      const full = path.join(dir, name);
      try {
        if (fs.existsSync(full) && fs.statSync(full).isFile()) return full;
      } catch (_) {}
    }
  }
  return '';
}

function CopyLibusbFromDir(srcDir, destDir) {
  if (process.platform !== 'win32') return;
  const src = path.join(srcDir, bundledLibusbName);
  const dst = path.join(destDir, bundledLibusbName);
  if (fs.existsSync(dst)) return;
  if (fs.existsSync(src)) {
    fs.copyFileSync(src, dst);
    console.log('[HDC config] 已复制', bundledLibusbName, '到', destDir);
  }
}

function TryMigrateLegacyRootHdc() {
  try {
    if (fs.existsSync(bundledHdcPath)) return;
    const legacyExe = path.join(__dirname, bundledHdcFileName);
    const legacyDll = path.join(__dirname, bundledLibusbName);
    if (!fs.existsSync(legacyExe)) return;
    fs.mkdirSync(bundleDir, { recursive: true });
    fs.copyFileSync(legacyExe, bundledHdcPath);
    if (fs.existsSync(legacyDll)) fs.copyFileSync(legacyDll, bundledLibusbPath);
    console.log('[HDC config] 已从项目根目录迁移到 hdc-bundle:', bundledHdcPath);
  } catch (e) {
    console.log('[HDC config] 迁移旧版 hdc 失败:', e.message || e);
  }
}

function EnsureBundledHdcFile() {
  try {
    fs.mkdirSync(bundleDir, { recursive: true });
    TryMigrateLegacyRootHdc();
    if (fs.existsSync(bundledHdcPath)) {
      const systemHdcPath = ResolveSystemHdcPath();
      if (systemHdcPath) CopyLibusbFromDir(path.dirname(systemHdcPath), bundleDir);
      return true;
    }
    const systemHdcPath = ResolveSystemHdcPath();
    if (!systemHdcPath) return false;
    fs.copyFileSync(systemHdcPath, bundledHdcPath);
    CopyLibusbFromDir(path.dirname(systemHdcPath), bundleDir);
    if (process.platform !== 'win32') {
      try { fs.chmodSync(bundledHdcPath, 0o755); } catch (_) {}
    }
    console.log('[HDC config] 已复制系统 hdc 到 hdc-bundle:', bundledHdcPath);
    return true;
  } catch (e) {
    console.log('[HDC config] 准备 hdc-bundle 失败:', e.message || e);
    return false;
  }
}

function LoadHdcConfig() {
  try {
    if (!fs.existsSync(hdcConfigFilePath)) return false;
    const raw = fs.readFileSync(hdcConfigFilePath, 'utf-8');
    const data = JSON.parse(raw);
    if (data && typeof data.hdcPath === 'string' && data.hdcPath.trim()) {
      hdcPath = data.hdcPath.trim();
    }
    return true;
  } catch (_) {
    return false;
  }
}

function SaveHdcConfig() {
  const configDir = path.dirname(hdcConfigFilePath);
  if (!fs.existsSync(configDir)) fs.mkdirSync(configDir, { recursive: true });
  const value = (hdcPath || '').trim();
  if (!value) {
    if (fs.existsSync(hdcConfigFilePath)) fs.unlinkSync(hdcConfigFilePath);
    return;
  }
  fs.writeFileSync(hdcConfigFilePath, JSON.stringify({ hdcPath: value }, null, 2), 'utf-8');
}

function GetHdcPath() {
  const configured = (hdcPath || '').trim();
  if (configured) return configured;
  if (fs.existsSync(bundledHdcPath)) return bundledHdcPath;
  return 'hdc';
}

function GetHdcConfigError() {
  const configured = (hdcPath || '').trim();
  if (!configured) return '';
  try {
    if (!fs.existsSync(configured)) {
      return `HDC 文件路径配置错误：文件不存在 -> ${configured}`;
    }
    const stat = fs.statSync(configured);
    if (!stat.isFile()) {
      return `HDC 文件路径配置错误：不是文件 -> ${configured}`;
    }
  } catch (e) {
    return `HDC 文件路径配置错误：${String(e.message || e)}`;
  }
  return '';
}

function QuoteExecPath(p) {
  if (!p) return 'hdc';
  return p.includes(' ') ? `"${p}"` : p;
}

EnsureBundledHdcFile();
LoadHdcConfig();

// 存储设备状态
let deviceMap = {};
// 存储每个客户端的 logcat 进程
const clientProcesses = new Map();

// 广播消息给所有连接的客户端
function Broadcast(data) {
  const msg = JSON.stringify(data);
  wss.clients.forEach(client => {
    if (client.readyState === 1) {
      client.send(msg);
    }
  });
}

// 执行 hdc 命令并返回 Promise
function RunHdc(args) {
  return new Promise((resolve, reject) => {
    const configError = GetHdcConfigError();
    if (configError) {
      reject(configError);
      return;
    }
    exec(`${QuoteExecPath(GetHdcPath())} ${args}`, { timeout: 8000 }, (err, stdout, stderr) => {
      if (err && !stdout) {
        reject(stderr || err.message);
      } else {
        resolve(stdout.trim());
      }
    });
  });
}

// 解析设备列表（hdc list targets：每行一个设备 ID，只显示连接中的）
function ParseDevices(output) {
  if (!output || output.includes('Empty') || output.includes('[Empty]')) return [];
  const lines = output.split('\n').map(l => l.trim()).filter(l => l && l !== 'Empty');
  return lines.map(line => {
    const id = line.split(/\s+/)[0] || line;
    return { id, status: '连接中', type: '' };
  }).filter(d => d.id);
}

function ParseForegroundAppName(output) {
  if (!output) return '';
  const lines = output.replace(/\r/g, '').split('\n');
  const appNameRegex = /app name\s*\[([^\]]+)\]/i;
  const foregroundRegex = /#FOREGROUND\b/i;

  // 按需求：找到含 #FOREGROUND 的行，检查其前十行里的 app name [xxx]
  for (let i = 0; i < lines.length; i++) {
    if (!foregroundRegex.test(lines[i])) continue;

    for (let offset = 1; offset <= 10; offset++) {
      const idx = i - offset;
      if (idx < 0) continue;
      const m = lines[idx].match(appNameRegex);
      if (m && m[1]) return m[1].trim();
    }
  }

  return '';
}

// 定时轮询设备列表
async function PollDevices() {
  try {
    const output = await RunHdc('list targets');
    const devices = ParseDevices(output);
    const newMap = {};
    devices.forEach(d => { newMap[d.id] = d; });

    // 检测新增设备
    devices.forEach(d => {
      if (!deviceMap[d.id]) {
        Broadcast({ type: 'device_connected', device: d });
      }
    });

    // 检测断开设备
    Object.keys(deviceMap).forEach(id => {
      if (!newMap[id]) {
        Broadcast({ type: 'device_disconnected', deviceId: id });
      }
    });

    deviceMap = newMap;
    Broadcast({ type: 'device_list', devices });
  } catch {
    Broadcast({ type: 'device_list', devices: [] });
  }
}

setInterval(PollDevices, 2000);
PollDevices();

// 自检：确认当前服务包含安装 HAP 接口
app.get('/api/ping', (req, res) => {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.json({ ok: true, hasInstallHap: true });
});

// REST API：获取设备列表
app.get('/api/devices', async (req, res) => {
  try {
    const output = await RunHdc('list targets');
    const devices = ParseDevices(output);
    res.json({ success: true, devices });
  } catch (e) {
    res.json({ success: false, devices: [], error: e });
  }
});

// REST API：文件配置（HDC 路径）
app.get('/api/config/file', (req, res) => {
  const saved = (hdcPath || '').trim();
  res.json({
    success: true,
    hdcPath: saved,
    bundledHdcPath,
    bundledExists: fs.existsSync(bundledHdcPath),
    effectiveHdcPath: GetHdcPath(),
  });
});

app.post('/api/config/file', (req, res) => {
  const value = req.body && typeof req.body.hdcPath === 'string' ? req.body.hdcPath.trim() : '';
  try {
    hdcPath = value;
    SaveHdcConfig();
    res.json({ success: true, hdcPath, effectiveHdcPath: GetHdcPath() });
  } catch (e) {
    res.status(500).json({ success: false, error: String(e.message || e) });
  }
});

app.get('/api/config/hdc-version', (req, res) => {
  exec(`${QuoteExecPath(GetHdcPath())} -v`, { timeout: 8000 }, (err, stdout, stderr) => {
    const output = `${stdout || ''}${stderr || ''}`.trim();
    if (err && !output) {
      return res.status(500).json({ success: false, error: err.message || '获取 hdc 版本失败' });
    }
    res.json({ success: true, output: output || '未获取到版本信息' });
  });
});

function ResolveHdcExportPaths() {
  if (process.platform !== 'win32') {
    return { error: '当前仅支持在 Windows 上导出 hdc.exe 与 libusb_shared.dll' };
  }
  const configError = GetHdcConfigError();
  if (configError) return { error: configError };

  const eff = GetHdcPath();
  let hdcFile;
  let libusbFile;

  if (!eff || eff === 'hdc') {
    if (fs.existsSync(bundledHdcPath)) {
      hdcFile = bundledHdcPath;
      libusbFile = bundledLibusbPath;
    } else {
      const sys = ResolveSystemHdcPath();
      if (!sys) {
        return { error: '未找到 hdc.exe，请将 hdc.exe 与 libusb_shared.dll 放入 hdc-bundle 或配置正确的 HDC 路径' };
      }
      hdcFile = sys;
      libusbFile = path.join(path.dirname(sys), bundledLibusbName);
    }
  } else {
    hdcFile = path.resolve(eff);
    libusbFile = path.join(path.dirname(hdcFile), bundledLibusbName);
  }

  if (!fs.existsSync(hdcFile)) return { error: `未找到文件：${hdcFile}` };
  if (!fs.existsSync(libusbFile)) {
    return { error: `未找到同目录下的 ${bundledLibusbName}，请将其与 hdc.exe 放在同一目录` };
  }
  return { hdcFile, libusbFile };
}

app.get('/api/config/export-hdc-bundle', (req, res) => {
  const resolved = ResolveHdcExportPaths();
  if (resolved.error) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    return res.status(400).json({ success: false, error: resolved.error });
  }
  const { hdcFile, libusbFile } = resolved;
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', 'attachment; filename="hdc-bundle-export.zip"');

  const archive = archiver('zip', { zlib: { level: 9 } });
  archive.on('error', (err) => {
    if (!res.headersSent) {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.status(500).json({ success: false, error: err.message || '打包失败' });
    }
  });
  archive.pipe(res);
  archive.file(hdcFile, { name: bundledHdcFileName });
  archive.file(libusbFile, { name: bundledLibusbName });
  archive.finalize();
});

// REST API：获取前台应用包名（按 #FOREGROUND 前两行的 app name 解析）
app.get('/api/foreground-app', (req, res) => {
  const configError = GetHdcConfigError();
  if (configError) return res.json({ success: false, error: configError });

  const deviceId = req.query && req.query.deviceId ? String(req.query.deviceId).trim() : '';
  const args = deviceId ? ['-t', deviceId, 'shell', 'aa', 'dump', '-a'] : ['shell', 'aa', 'dump', '-a'];
  const proc = spawn(GetHdcPath(), args);
  let stdout = '';
  let stderr = '';

  proc.stdout.on('data', (d) => { stdout += d.toString(); });
  proc.stderr.on('data', (d) => { stderr += d.toString(); });

  proc.on('close', (code) => {
    const raw = [stdout, stderr].filter(Boolean).join('\n').trim();
    if (code !== 0) {
      return res.json({ success: false, error: stderr.trim() || '获取前台应用失败', raw });
    }
    const packageName = ParseForegroundAppName(stdout);
    if (!packageName) {
      return res.json({ success: false, error: '未找到前台应用包名', raw });
    }
    res.json({ success: true, packageName, raw });
  });

  proc.on('error', (err) => {
    res.json({ success: false, error: err.message || 'hdc 执行失败' });
  });
});

// REST API：安装 HAP 包（直接使用上传的包路径，hdc install 安装）
app.post('/api/install-hap', upload.single('hap'), (req, res) => {
  function sendJson(code, data) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.status(code).json(data);
  }
  try {
    const configError = GetHdcConfigError();
    if (configError) {
      return sendJson(400, { success: false, error: configError });
    }

    const file = req.file;
    const deviceId = (req.body && req.body.deviceId) ? String(req.body.deviceId).trim() : '';

    if (!file || !file.path) {
      return sendJson(400, { success: false, error: '未收到 HAP 文件' });
    }

    const localPath = path.resolve(file.path);
    const args = deviceId ? ['-t', deviceId, 'install', localPath] : ['install', localPath];

    console.log('[HAP install] 开始安装:', localPath, deviceId ? `(设备: ${deviceId})` : '');
    const proc = spawn(GetHdcPath(), args);
    let stdout = '';
    let stderr = '';
    const timeoutMs = 120000;
    const timer = setTimeout(() => {
      try { proc.kill(); } catch (_) {}
      console.log('[HAP install] 已超时并终止');
    }, timeoutMs);
    proc.stdout.on('data', (d) => {
      const s = d.toString();
      stdout += s;
      process.stdout.write('[HAP install] ' + s.replace(/\n/g, '\n[HAP install] '));
    });
    proc.stderr.on('data', (d) => {
      const s = d.toString();
      stderr += s;
      process.stderr.write('[HAP install] ' + s.replace(/\n/g, '\n[HAP install] '));
    });
    proc.on('close', (code) => {
      clearTimeout(timer);
      try { fs.unlinkSync(localPath); } catch (_) {}
      const output = [stdout, stderr].filter(Boolean).join('\n').trim();
      console.log('[HAP install] 结束, exitCode:', code, code === 0 ? '成功' : '失败');
      if (code !== 0) {
        return sendJson(200, { success: false, output, error: output || '安装失败' });
      }
      sendJson(200, { success: true, output: output || '安装完成' });
    });
    proc.on('error', (err) => {
      clearTimeout(timer);
      try { fs.unlinkSync(localPath); } catch (_) {}
      console.log('[HAP install] 错误:', err.message);
      sendJson(500, { success: false, error: err.message || 'hdc 命令执行失败' });
    });
  } catch (e) {
    sendJson(500, { success: false, error: String(e.message || e) });
  }
});

// REST API：执行自定义 hdc 命令
app.post('/api/exec', (req, res) => {
  const { command } = req.body;
  if (!command) return res.json({ success: false, error: '命令不能为空' });
  const configError = GetHdcConfigError();
  if (configError) return res.json({ success: false, error: configError });

  // 安全过滤：只允许 hdc 开头的命令
  const safeCmd = command.trim().replace(/^hdc\s*/i, '');
  exec(`${QuoteExecPath(GetHdcPath())} ${safeCmd}`, { timeout: 15000 }, (err, stdout, stderr) => {
    res.json({
      success: !err,
      output: stdout || stderr || '',
      error: err ? err.message : null,
    });
  });
});

// WebSocket 处理
wss.on('connection', (ws) => {
  console.log('[WS] 客户端已连接');

  // 发送当前设备列表
  ws.send(JSON.stringify({ type: 'device_list', devices: Object.values(deviceMap) }));

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }

    if (msg.type === 'start_logcat') {
      StartLogcat(ws, msg.deviceId, msg.filter);
    } else if (msg.type === 'stop_logcat') {
      StopLogcat(ws);
    } else if (msg.type === 'exec_command') {
      ExecCommand(ws, msg.command, msg.deviceId);
    }
  });

  ws.on('close', () => {
    StopLogcat(ws);
    console.log('[WS] 客户端已断开');
  });
});

// 启动 logcat 流
function StartLogcat(ws, deviceId, filter) {
  StopLogcat(ws);
  const configError = GetHdcConfigError();
  if (configError) {
    if (ws.readyState === 1) {
      ws.send(JSON.stringify({ type: 'log', level: 'E', tag: 'SYSTEM', message: configError, raw: configError }));
      ws.send(JSON.stringify({ type: 'logcat_stopped' }));
    }
    return;
  }

  const args = deviceId
    ? ['-t', deviceId, 'shell', 'hilog']
    : ['shell', 'hilog'];

  if (filter) args.push('-T', filter);

  const proc = spawn(GetHdcPath(), args);
  clientProcesses.set(ws, proc);

  ws.send(JSON.stringify({ type: 'logcat_started', deviceId }));

  proc.stdout.on('data', (data) => {
    const lines = data.toString().split('\n');
    lines.forEach(line => {
      if (!line.trim()) return;
      const parsed = ParseLogLine(line);
      if (ws.readyState === 1) {
        ws.send(JSON.stringify({ type: 'log', ...parsed }));
      }
    });
  });

  proc.stderr.on('data', (data) => {
    if (ws.readyState === 1) {
      ws.send(JSON.stringify({ type: 'log', level: 'E', tag: 'SYSTEM', message: data.toString(), raw: data.toString() }));
    }
  });

  proc.on('close', () => {
    // 若进程是被 StopLogcat 主动终止的，map 里已删除，无需重复通知
    if (clientProcesses.has(ws)) {
      clientProcesses.delete(ws);
      if (ws.readyState === 1) {
        ws.send(JSON.stringify({ type: 'logcat_stopped' }));
      }
    }
  });
}

// 停止 logcat
function StopLogcat(ws) {
  const proc = clientProcesses.get(ws);
  if (proc) {
    clientProcesses.delete(ws);

    // Windows 上需要强制终止整个进程树，否则 hdc 派生的子进程不会退出
    if (process.platform === 'win32') {
      exec(`taskkill /PID ${proc.pid} /T /F`, () => {});
    } else {
      proc.kill('SIGTERM');
    }

    // 立即通知前端，不等待 close 事件（Windows 上可能延迟）
    if (ws.readyState === 1) {
      ws.send(JSON.stringify({ type: 'logcat_stopped' }));
    }
  }
}

// 执行命令并通过 WS 流式返回
function ParseCommandArgs(command) {
  const raw = String(command || '').trim().replace(/^hdc\s*/i, '');
  if (!raw) return [];
  const tokens = raw.match(/"[^"]*"|'[^']*'|\S+/g) || [];
  return tokens.map(t => t.replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1'));
}

function ShouldInjectDevice(args) {
  if (!args || args.length === 0) return false;
  if (args.includes('-t') || args.includes('--target')) return false;
  const first = String(args[0] || '').toLowerCase();
  if (!first) return false;
  if (first === 'list' || first === 'help' || first === '-v' || first === 'version') return false;
  return true;
}

function ExecCommand(ws, command, deviceId) {
  if (!command) return;
  const configError = GetHdcConfigError();
  if (configError) {
    if (ws.readyState === 1) {
      ws.send(JSON.stringify({ type: 'cmd_start', command }));
      ws.send(JSON.stringify({ type: 'cmd_output', output: configError, isError: true }));
      ws.send(JSON.stringify({ type: 'cmd_end', exitCode: 1 }));
    }
    return;
  }
  const args = ParseCommandArgs(command);
  const selectedDeviceId = String(deviceId || '').trim();
  const finalArgs = (selectedDeviceId && ShouldInjectDevice(args))
    ? ['-t', selectedDeviceId, ...args]
    : args;
  const proc = spawn(GetHdcPath(), finalArgs);

  ws.send(JSON.stringify({ type: 'cmd_start', command }));

  proc.stdout.on('data', data => {
    if (ws.readyState === 1) {
      ws.send(JSON.stringify({ type: 'cmd_output', output: data.toString() }));
    }
  });
  proc.stderr.on('data', data => {
    if (ws.readyState === 1) {
      ws.send(JSON.stringify({ type: 'cmd_output', output: data.toString(), isError: true }));
    }
  });
  proc.on('close', code => {
    if (ws.readyState === 1) {
      ws.send(JSON.stringify({ type: 'cmd_end', exitCode: code }));
    }
  });
}

// 解析 hilog 日志行
// 格式: MM-DD HH:MM:SS.mmm PID-TID/TAG LEVEL/DOMAIN: message
function ParseLogLine(line) {
  const pattern = /^(\d{2}-\d{2}\s[\d:.]+)\s+(\d+)-(\d+)\s+([A-Z])\/(\S+):\s+(.*)$/;
  const match = line.match(pattern);
  if (match) {
    return {
      raw: line,
      time: match[1],
      pid: match[2],
      tid: match[3],
      level: match[4],
      tag: match[5],
      message: match[6],
    };
  }
  return { raw: line, level: 'I', tag: 'RAW', message: line, time: '' };
}

app.use((err, req, res, next) => {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (err instanceof multer.MulterError) {
    return res.status(400).json({ success: false, error: err.code === 'LIMIT_FILE_SIZE' ? '文件过大（最大 10GB）' : err.message });
  }
  if (err && err.message) {
    return res.status(400).json({ success: false, error: err.message });
  }
  next(err);
});

const defaultPort = Number(process.env.PORT) || 9999;
const fixedPortMode = process.env.HDC_FIXED_PORT === '1';
const portRetryCount = (isPackaged || fixedPortMode) ? 0 : 20;

function StartServer(port, retriesLeft) {
  const OnError = (err) => {
    server.off('listening', OnListening);
    if (err && err.code === 'EADDRINUSE' && (isPackaged || fixedPortMode)) {
      console.error(`[Server] 端口 ${port} 已被占用。exe 内页面固定访问 http://localhost:${defaultPort} ，请先释放该端口后重试。`);
      process.exit(1);
      return;
    }
    if (err && err.code === 'EADDRINUSE' && retriesLeft > 0) {
      const nextPort = port + 1;
      console.log(`[Server] 端口 ${port} 已占用，尝试端口 ${nextPort}...`);
      setTimeout(() => StartServer(nextPort, retriesLeft - 1), 50);
      return;
    }
    console.error('[Server] 启动失败:', err && err.message ? err.message : err);
    process.exit(1);
  };

  const OnListening = () => {
    server.off('error', OnError);
    console.log(`\n🌸 HDC Shell Web 已启动: http://localhost:${port}\n`);
  };

  server.once('error', OnError);
  server.once('listening', OnListening);
  server.listen(port);
}

StartServer(defaultPort, portRetryCount);
