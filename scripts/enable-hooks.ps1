$ErrorActionPreference = "Stop"
# 兼容目标：仓库 clone 后 hooks 仍是默认 .git/hooks。此脚本把仓库配置切到版本化的 .githooks/。
# 用法：powershell -ExecutionPolicy Bypass -File scripts/enable-hooks.ps1
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Push-Location $repoRoot
try {
    git config core.hooksPath .githooks
    $path = git config core.hooksPath
    Write-Host "core.hooksPath = $path"
    Write-Host "已启用：pre-commit（敏感信息扫描） + commit-msg（提交信息校验）"
}
finally {
    Pop-Location
}
