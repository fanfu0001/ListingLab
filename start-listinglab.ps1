param([switch]$NoBrowser)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot

try {
    $nodeCommand = Get-Command node.exe -ErrorAction SilentlyContinue
    if (-not $nodeCommand) { throw '未找到 Node.js。请安装 Node.js 24 LTS，重新打开启动脚本。' }
    $nodePath = $nodeCommand.Source
    if (-not (Test-Path -LiteralPath '.env')) {
        Copy-Item -LiteralPath '.env.example' -Destination '.env'
        Write-Host '已从模板创建 .env；真实生图需要配置 API 密钥。'
    }

    $port = 4173
    foreach ($line in Get-Content -LiteralPath '.env' -Encoding UTF8) {
        if ($line -match '^\s*PORT\s*=\s*["'']?(\d+)["'']?\s*$') { $port = [int]$Matches[1] }
    }
    if ($port -lt 1 -or $port -gt 65535) { throw '.env 中的 PORT 无效。' }
    $siteUrl = "http://127.0.0.1:$port/"
    function Test-ListingLab {
        try {
            $health = Invoke-RestMethod -Uri ($siteUrl + 'api/health') -TimeoutSec 2
            return ($health.ok -eq $true -and $health.service -eq 'ListingLab')
        } catch { return $false }
    }

    if (Test-ListingLab) {
        Write-Host "网站已经运行：$siteUrl" -ForegroundColor Green
        if (-not $NoBrowser) { Start-Process $siteUrl }
        exit 0
    }
    if (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) {
        throw "端口 $port 已被其他程序占用；请检查占用程序或修改 .env 的 PORT。"
    }

    if (-not (Test-Path -LiteralPath 'node_modules/fastify/package.json')) {
        $pnpmCommand = Get-Command pnpm.cmd -ErrorAction SilentlyContinue
        if (-not $pnpmCommand) { throw '项目依赖未安装，且未找到 pnpm。请安装 pnpm 后重新启动。' }
        Write-Host '首次启动，正在安装依赖…'
        & $pnpmCommand.Source install --frozen-lockfile
        if ($LASTEXITCODE -ne 0) { throw '依赖安装失败，请检查网络后重试。' }
    }

    $logDir = Join-Path $PSScriptRoot 'data/logs'
    New-Item -ItemType Directory -Path $logDir -Force | Out-Null
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss-fff'
    $stdoutPath = Join-Path $logDir "server-$stamp.log"
    $stderrPath = Join-Path $logDir "server-$stamp.error.log"
    $env:PORT = [string]$port
    $env:HOST = '127.0.0.1'
    $serverProcess = Start-Process -FilePath $nodePath -ArgumentList 'server.mjs' -WorkingDirectory $PSScriptRoot -WindowStyle Hidden -RedirectStandardOutput $stdoutPath -RedirectStandardError $stderrPath -PassThru
    Write-Host '正在启动 ListingLab…'
    $deadline = (Get-Date).AddSeconds(45)
    do {
        if (Test-ListingLab) {
            Write-Host "启动成功：$siteUrl" -ForegroundColor Green
            Write-Host "后台运行中，关闭此窗口不影响访问。日志：$logDir"
            if (-not $NoBrowser) { Start-Process $siteUrl }
            exit 0
        }
        $serverProcess.Refresh()
        if ($serverProcess.HasExited) { throw "服务启动失败，请查看错误日志：$stderrPath" }
        Start-Sleep -Milliseconds 500
    } while ((Get-Date) -lt $deadline)
    throw "启动等待超时，进程可能仍在初始化。请稍后重试启动脚本；日志：$stderrPath"
} catch {
    Write-Host ("启动失败：" + $_.Exception.Message) -ForegroundColor Red
    exit 1
}
