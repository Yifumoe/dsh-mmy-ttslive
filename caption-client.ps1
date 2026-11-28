# One asynchronous request at a time. The dispatcher only reads completed tasks.
function Update-CaptionPort($poll) {
  try {
    $port = 0
    if ([int]::TryParse([IO.File]::ReadAllText($poll.PortFile).Trim(), [ref]$port) -and $port -ge 1 -and $port -le 65535) {
      $poll.Port = $port
    }
  } catch {
    # The server can publish the port after the window starts.
  }
}

function Start-CaptionRequest($client, $poll) {
  if ($null -ne $poll.Request) { return }
  $uri = 'http://127.0.0.1:' + $poll.Port + '/next?since=' + $poll.Since
  if ($poll.Instance) { $uri += '&instance=' + [Uri]::EscapeDataString($poll.Instance) }
  $poll.Request = $client.GetStringAsync($uri)
}

function Receive-Caption($poll) {
  if ($null -eq $poll.Request -or -not $poll.Request.IsCompleted) { return }
  $request = $poll.Request
  $poll.Request = $null
  $result = $request.GetAwaiter().GetResult() | ConvertFrom-Json
  $seq = 0L
  if (($result.has -isnot [bool]) -or (-not [long]::TryParse([string]$result.seq, [ref]$seq)) -or $seq -lt 0) {
    throw 'Invalid caption response'
  }

  # Also accept older servers. A lower sequence tells us to reset the cursor.
  $poll.Since = $seq
  $poll.Instance = [string]$result.instance
  if ($result.has) { return $result }
}
