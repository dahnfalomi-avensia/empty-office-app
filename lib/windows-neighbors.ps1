param([switch]$List)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$adapters = @([System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces() |
    Where-Object { $_.OperationalStatus -eq 'Up' -and $_.NetworkInterfaceType -ne 'Loopback' })

if ($List) {
    $adapters | ForEach-Object {
        $adapter = $_
        $properties = $adapter.GetIPProperties()
        foreach ($unicast in $properties.UnicastAddresses) {
            if ($unicast.Address.AddressFamily -ne 'InterNetwork') { continue }
            [PSCustomObject]@{
                Interface = $adapter.Name
                IPv4 = $unicast.Address.IPAddressToString
                Prefix = $unicast.PrefixLength
                Gateway = ($properties.GatewayAddresses |
                    Where-Object { $_.Address.AddressFamily -eq 'InterNetwork' } |
                    Select-Object -First 1).Address.IPAddressToString
            }
        }
    } | Format-Table -AutoSize | Out-String
    exit
}

$adapter = $adapters | Where-Object Name -eq $env:OFFICE_INTERFACE | Select-Object -First 1
$alternatives = if ($env:OFFICE_SCAN_ALTERNATE_ADAPTERS) { ConvertFrom-Json -InputObject $env:OFFICE_SCAN_ALTERNATE_ADAPTERS }
if ($alternatives) {
    $route = Find-NetRoute -RemoteIPAddress $env:OFFICE_SCAN_REFERENCE | Select-Object -First 1
    $configured = @($env:OFFICE_INTERFACE) + @($alternatives)
    $adapter = $adapters | Where-Object {
        $configured -contains $_.Name -and $_.GetIPProperties().GetIPv4Properties().Index -eq $route.InterfaceIndex
    } | Select-Object -First 1
    if (-not $adapter) { throw 'Windows routes the reference IP through an adapter outside the configured scan coverage.' }
}
if (-not $adapter) { throw 'The configured interface is unavailable.' }

function Convert-IPv4ToNumber([System.Net.IPAddress]$address) {
    $bytes = $address.GetAddressBytes()
    [Array]::Reverse($bytes)
    return [BitConverter]::ToUInt32($bytes, 0)
}

$properties = $adapter.GetIPProperties()
$network = [uint64]$env:OFFICE_SCAN_NETWORK
$lastAddress = [uint64]$env:OFFICE_SCAN_LAST
$localAddresses = @($properties.UnicastAddresses | Where-Object { $_.Address.AddressFamily -eq 'InterNetwork' })
$coversSubnet = $localAddresses | Where-Object {
    $local = [uint64](Convert-IPv4ToNumber $_.Address)
    $size = [uint64]1 -shl (32 - $_.PrefixLength)
    $first = $local - ($local % $size)
    $first -le $network -and ($first + $size - 1) -ge $lastAddress
}
if (-not $coversSubnet) { throw 'The configured subnet is not on the selected interface.' }

$interfaceIndex = $properties.GetIPv4Properties().Index
$targets = @(for ($address = $network + 1; $address -lt $lastAddress; $address++) {
    $bytes = [BitConverter]::GetBytes([uint32]$address)
    [Array]::Reverse($bytes)
    [System.Net.IPAddress]::new($bytes)
})
$localIps = @($adapters | ForEach-Object {
    $_.GetIPProperties().UnicastAddresses |
        Where-Object { $_.Address.AddressFamily -eq 'InterNetwork' } |
        ForEach-Object { $_.Address.IPAddressToString }
})
for ($offset = 0; $offset -lt $targets.Count; $offset += 32) {
    $probes = @()
    try {
        $tasks = @(for ($i = $offset; $i -lt [Math]::Min($offset + 32, $targets.Count); $i++) {
            if ($localIps -contains $targets[$i].IPAddressToString) { continue }
            $ping = [System.Net.NetworkInformation.Ping]::new()
            $probes += $ping
            $ping.SendPingAsync($targets[$i], 300)
        })
        if ($tasks.Count) { [System.Threading.Tasks.Task]::WaitAll([System.Threading.Tasks.Task[]]$tasks) }
    } finally {
        foreach ($probe in $probes) { $probe.Dispose() }
    }
}

# Windows may still be verifying neighbors after the ping tasks finish.
$settleTimer = [System.Diagnostics.Stopwatch]::StartNew()
do {
    $neighbors = @(netsh.exe interface ipv4 show neighbors "interface=$interfaceIndex")
    if ($LASTEXITCODE -ne 0) { throw 'Windows could not read its neighbor table.' }

    $checkingNeighbors = $false
    foreach ($line in $neighbors) {
        if ($line -match '^\s*(\d{1,3}(?:\.\d{1,3}){3})\s+.*\b(?:Incomplete|Delay|Probe)\s*$') {
            $neighborAddress = Convert-IPv4ToNumber ([System.Net.IPAddress]$Matches[1])
            if ($neighborAddress -gt $network -and $neighborAddress -lt $lastAddress) {
                $checkingNeighbors = $true
                break
            }
        }
    }
    if (-not $checkingNeighbors -or $settleTimer.ElapsedMilliseconds -ge 7000) { break }
    Start-Sleep -Milliseconds 400
} while ($true)

[PSCustomObject]@{
    interfaceId = $adapter.Id
    scannerMac = ($adapter.GetPhysicalAddress().GetAddressBytes() | ForEach-Object { $_.ToString('x2') }) -join '-'
    localIps = $localIps
    neighbors = @($neighbors)
} | ConvertTo-Json -Compress
