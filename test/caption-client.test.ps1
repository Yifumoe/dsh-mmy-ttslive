$ErrorActionPreference = 'Stop'
. (Join-Path (Split-Path $PSScriptRoot -Parent) 'caption-client.ps1')

function Assert-Equal($actual, $expected, [string]$message) {
  if ($actual -cne $expected) { throw "${message}: expected '$expected', got '$actual'" }
}

$portFile = [IO.Path]::GetTempFileName()
try {
  $poll = @{ PortFile = $portFile; Port = 7788; Since = 50L; Instance = 'old'; Request = $null }
  $client = [pscustomobject]@{
    Requests = @()
    Response = [System.Threading.Tasks.TaskCompletionSource[string]]::new()
  }
  $client | Add-Member -MemberType ScriptMethod -Name GetStringAsync -Value {
    param($uri)
    $this.Requests += $uri
    return $this.Response.Task
  }
  Start-CaptionRequest $client $poll
  Start-CaptionRequest $client $poll
  Assert-Equal $client.Requests.Count 1 'Only one in-flight request'
  Assert-Equal $client.Requests[0] 'http://127.0.0.1:7788/next?since=50&instance=old' 'Send the current cursor'
  Assert-Equal (Receive-Caption $poll) $null 'Do not wait on an incomplete task'
  $client.Response.SetResult('{"has":true,"instance":"new","seq":0,"text":"","live":false}')
  $reset = Receive-Caption $poll
  Assert-Equal $reset.live $false 'An empty replacement server is inactive'
  Assert-Equal $poll.Since 0 'Reset the cursor'
  Assert-Equal $poll.Instance 'new' 'Store the replacement instance'
  Assert-Equal $poll.Request $null 'Mark completion'

  [IO.File]::WriteAllText($portFile, '7791')
  Update-CaptionPort $poll
  $client.Response = [System.Threading.Tasks.TaskCompletionSource[string]]::new()
  Start-CaptionRequest $client $poll
  Assert-Equal $client.Requests[1] 'http://127.0.0.1:7791/next?since=0&instance=new' 'Use the republished port'
  $client.Response.SetResult('{"has":true,"seq":3,"text":"new caption","live":true}')
  Assert-Equal (Receive-Caption $poll).text 'new caption' 'Accept a legacy server response'
  Assert-Equal $poll.Since 3 'Advance after the legacy response'

  $client.Response = [System.Threading.Tasks.TaskCompletionSource[string]]::new()
  Start-CaptionRequest $client $poll
  $client.Response.SetCanceled()
  $failed = $false
  try { Receive-Caption $poll } catch { $failed = $true }
  Assert-Equal $failed $true 'Propagate a cancelled poll to recovery logic'
  Assert-Equal $poll.Request $null 'Allow retry after failure'
  Write-Host 'Caption poll checks passed.'
} finally {
  [IO.File]::Delete($portFile)
}
