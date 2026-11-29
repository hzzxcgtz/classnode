import { X509Certificate } from 'node:crypto';

function windowsRootScript(publicCertificate: string, operation: 'install' | 'remove'): string {
  const root = new X509Certificate(publicCertificate);
  const installing = operation === 'install';
  const fingerprint = root.fingerprint256.replaceAll(':', '');
  const thumbprint = root.fingerprint.replaceAll(':', '');
  const action = installing ? `
  $bytes = [Convert]::FromBase64String($env:CN_ROOT_DER)
  $hasher = [Security.Cryptography.SHA256]::Create()
  try {
    $hash = [BitConverter]::ToString($hasher.ComputeHash($bytes)).Replace('-', '')
  } finally {
    $hasher.Dispose()
  }
  if ($hash -ne '${fingerprint}') { throw '内置证书指纹不匹配。' }
  $file = [IO.Path]::Combine([IO.Path]::GetTempPath(), ('ClassNode-' + [Guid]::NewGuid().ToString() + '.cer'))
  try {
    [IO.File]::WriteAllBytes($file, $bytes)
    Write-Host '正在安装。如果 Windows 弹出证书确认窗口，请核对指纹后选择“是”。'
    & $certutil -user -addstore Root $file
    if ($LASTEXITCODE -ne 0) { throw "Windows 返回错误码 $LASTEXITCODE。" }
  } finally {
    [IO.File]::Delete($file)
  }
  if (-not (Test-ClassNodeRoot)) { throw '安装后仍查不到证书。' }
  Write-Host '证书已安装并核对成功。请完全退出并重开 Chrome，然后打开课堂链接。'
` : `
  & $certutil -user -delstore Root $thumbprint
  if ($LASTEXITCODE -ne 0) { throw "Windows 返回错误码 $LASTEXITCODE。" }
  if (Test-ClassNodeRoot) { throw '证书仍能查到，可能由机房统一部署。' }
  Write-Host '支点课堂证书已移除并核对成功。'
`;

  const powershell = `
$ErrorActionPreference = 'Stop'
$thumbprint = '${thumbprint}'
$certutil = Join-Path $env:SystemRoot 'System32\\certutil.exe'
function Test-ClassNodeRoot {
  $store = [Security.Cryptography.X509Certificates.X509Store]::new('Root', 'CurrentUser')
  try {
    $store.Open([Security.Cryptography.X509Certificates.OpenFlags]::ReadOnly)
    return ($store.Certificates.Find('FindByThumbprint', $thumbprint, $false).Count -gt 0)
  } finally {
    $store.Close()
  }
}
try {
  Write-Host '当前 Windows 账号：' ([Security.Principal.WindowsIdentity]::GetCurrent().Name)
  Write-Host '支点课堂证书指纹：${root.fingerprint256}'
  if (${installing ? '' : '-not '}(Test-ClassNodeRoot)) {
    Write-Host '${installing ? '当前账号已有这张证书，无需重复安装。' : '当前账号已经查不到这张证书。'}'
    exit 0
  }
  $answer = Read-Host '请核对指纹。确认${installing ? '安装' : '移除'}请输入 Y，再按回车。直接按回车则取消'
  if ($answer -ne 'Y') {
    Write-Host '已取消。'
    exit 1
  }
${action}
  exit 0
} catch {
  Write-Host ('证书操作未完成：' + $_.Exception.Message)
  Write-Host '请把这个窗口的提示截图发给老师或机房管理员。'
  exit 1
}
`.trim();
  // cmd.exe reads only ASCII. PowerShell receives the Chinese messages as UTF-16LE.
  const command = `"%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoProfile -EncodedCommand ${Buffer.from(powershell, 'utf16le').toString('base64')}`;
  return [
    '@echo off',
    'setlocal EnableExtensions DisableDelayedExpansion',
    'set "ERRORLEVEL="',
    ...(installing ? [`set "CN_ROOT_DER=${root.raw.toString('base64')}"`] : []),
    command,
    'set "CN_STATUS=%errorlevel%"',
    'pause',
    'exit /b %CN_STATUS%',
    '',
  ].join('\r\n');
}

/** Build a standalone Windows installer from the public ClassNode root certificate. */
export function windowsRootInstaller(publicCertificate: string): string {
  return windowsRootScript(publicCertificate, 'install');
}

/** Build a remover for the same root and current Windows user. */
export function windowsRootRemover(publicCertificate: string): string {
  return windowsRootScript(publicCertificate, 'remove');
}
