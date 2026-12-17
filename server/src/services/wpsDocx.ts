/**
 * Word 报告的目录页码后处理。
 *
 * TOC 是 Word 域：页码只有阅读器「更新域」时才会生成。实测 WPS 打开 docx 不会自动更新域
 * （w:updateFields 空值/true/1 三种写法都无效），所以导出时必须先把页码烘焙进文档。
 * 这里用本机 WPS 的隐藏实例打开报告、更新目录并另存：WPS 的排版就是用户实际看到的排版，
 * 页码天然一致；Word 打开后仍会按 updateFields 重新计算，不影响其他阅读器。
 *
 * 非 Windows、未安装 WPS、超时或并发排队失败时原样返回：目录条目仍然可见，只是没有页码。
 */
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const TIMEOUT_MS = 60_000;
/** taskkill 之后等待子进程退出的兜底时长：超时也要返回，不能把导出请求挂死。 */
const KILL_GRACE_MS = 5_000;
/** WPS 未安装时缓存一段时间，避免每次导出都等待 COM 失败。 */
const UNAVAILABLE_TTL_MS = 10 * 60_000;

/** ASCII-only：Windows PowerShell 5.1 按 ANSI 读取脚本，含中文会破坏传入的路径。 */
const WPS_SCRIPT = String.raw`param([Parameter(Mandatory=$true)][string]$InPath,[Parameter(Mandatory=$true)][string]$OutPath)
$ErrorActionPreference = 'Stop'
$app = $null
$doc = $null
try {
  try {
    $app = New-Object -ComObject KWPS.Application
  } catch {
    try { $app = New-Object -ComObject WPS.Application } catch { exit 2 }
  }
  $app.Visible = $false
  $doc = $app.Documents.Open($InPath, $false, $false)
  if ($doc.TablesOfContents.Count -lt 1) { [Console]::Error.WriteLine('toc not found'); exit 3 }
  $toc = $doc.TablesOfContents.Item(1)
  $toc.Update()
  foreach ($p in $toc.Range.Paragraphs) {
    $p.SpaceBefore = 0
    $p.SpaceAfter = 0
    $p.LineSpacingRule = 0
  }
  $last = $toc.Range.Paragraphs.Last
  if (([string]$last.Range.Text).Trim().Length -eq 0) {
    $last.Range.Font.Size = 1
    $last.LineSpacingRule = 4
    $last.LineSpacing = 1
  }
  foreach ($f in $doc.Fields) {
    if ($f.Code.Text -match 'PAGEREF') { $f.Update() }
  }
  $doc.SaveAs2($OutPath, 16)
  $doc.Close(0)
  $doc = $null
  $app.Quit()
  $app = $null
  try {
    Add-Type -AssemblyName System.IO.Compression
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = [System.IO.Compression.ZipFile]::Open($OutPath, [System.IO.Compression.ZipArchiveMode]::Update)
    try {
      $entry = $zip.GetEntry('word/settings.xml')
      if ($entry) {
        $reader = New-Object System.IO.StreamReader($entry.Open())
        $xml = $reader.ReadToEnd()
        $reader.Close()
        if ($xml -notmatch '<w:updateFields') {
          $xml = $xml -replace '<w:compat>', '<w:updateFields/><w:compat>'
          $entry.Delete()
          $newEntry = $zip.CreateEntry('word/settings.xml')
          $writer = New-Object System.IO.StreamWriter($newEntry.Open())
          $writer.Write($xml)
          $writer.Close()
        }
      }
    } finally { $zip.Dispose() }
  } catch {
    [Console]::Error.WriteLine('settings patch failed: ' + $_.Exception.Message)
  }
  exit 0
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
} finally {
  if ($doc) { try { $doc.Close(0) } catch {} }
  if ($app) { try { $app.Quit() } catch {} }
}`;

let unavailableUntil = 0;
let queue: Promise<unknown> = Promise.resolve();

/** WPS 是单实例 GUI 自动化，串行执行，避免并发导出互相抢占 COM。 */
function serialize<T>(task: () => Promise<T>): Promise<T> {
  const result = queue.then(task, task);
  queue = result.catch(() => undefined);
  return result;
}

export function updateDocxTocWithWps(buffer: Buffer): Promise<Buffer> {
  if (process.platform !== 'win32' || Date.now() < unavailableUntil) return Promise.resolve(buffer);
  return serialize(() => runWpsUpdate(buffer));
}

async function runWpsUpdate(buffer: Buffer): Promise<Buffer> {
  let dir: string | null = null;
  try {
    dir = await mkdtemp(join(tmpdir(), 'tcm-wps-toc-'));
    const input = join(dir, 'report-in.docx');
    const output = join(dir, 'report-out.docx');
    const script = join(dir, 'update-toc.ps1');
    await writeFile(input, buffer);
    await writeFile(script, WPS_SCRIPT, 'utf8');
    const code = await runScript(script, input, output);
    if (code === null) return buffer;
    if (code === 2) {
      unavailableUntil = Date.now() + UNAVAILABLE_TTL_MS;
      console.warn('[report] 未检测到 WPS 自动化组件，Word 报告目录将不带页码');
      return buffer;
    }
    if (code !== 0) {
      console.warn(`[report] WPS 更新目录失败（退出码 ${code}），Word 报告目录将不带页码`);
      return buffer;
    }
    const updated = await readFile(output);
    if (updated.length < 1024 || updated[0] !== 0x50 || updated[1] !== 0x4b) {
      console.warn('[report] WPS 输出不是有效 docx，退回未更新版本');
      return buffer;
    }
    return updated;
  } catch (error) {
    console.warn(`[report] WPS 更新目录异常，Word 报告目录将不带页码: ${error instanceof Error ? error.message : error}`);
    return buffer;
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

function runScript(script: string, input: string, output: string): Promise<number | null> {
  return new Promise((resolve) => {
    const systemRoot = process.env.SystemRoot || 'C:\\Windows';
    const executable = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const child = spawn(executable, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, input, output], {
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    let settled = false;
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let killGraceTimer: ReturnType<typeof setTimeout> | undefined;
    // 清理失败路径与超时路径都必须汇合到一次 resolve，避免 close 与超时各回一次
    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(killGraceTimer);
      resolve(code);
    };
    child.stderr?.on('data', (chunk) => {
      if (stderr.length < 4000) stderr += String(chunk);
    });
    timer = setTimeout(() => {
      timedOut = true;
      console.warn(`[report] WPS 更新目录超时（${TIMEOUT_MS}ms）`);
      spawn(join(systemRoot, 'System32', 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }).unref?.();
      // 等子进程真正退出再返回：调用方随后删除临时目录，WPS 仍持有文件会让清理失败并残留文件
      killGraceTimer = setTimeout(() => finish(null), KILL_GRACE_MS);
    }, TIMEOUT_MS);
    child.on('error', () => finish(null));
    child.on('close', (code) => {
      const message = stderr.trim();
      if (message && (code !== 0 || message.includes('settings patch failed'))) {
        console.warn(`[report] WPS 更新目录 stderr: ${message.slice(0, 500)}`);
      }
      finish(timedOut ? null : code);
    });
  });
}
