# Exercise generated scripts without installing or updating any programs.
$ErrorActionPreference = 'Stop'
function winget {
  $script:calls.Add(($args -join ' '))
  $global:LASTEXITCODE = 0
}
foreach ($action in 'install', 'upgrade') {
  $script:calls = [System.Collections.Generic.List[string]]::new()
  $env:TEST_ACTION = $action
  $source = node --import tsx --input-type=module -e "import {generatePackScript} from './src/shared/packParser.ts'; console.log(generatePackScript(['Git.Git','AT&T.GlobalNetworkClient'],'ps1',false,undefined,{actionMode:process.env.TEST_ACTION}).code)"
  if ($LASTEXITCODE -ne 0) { throw 'Failed to generate PowerShell script' }
  & ([scriptblock]::Create($source -join "`n"))
  if ($script:calls.Count -ne 2) { throw 'Unexpected package count' }
  if ($script:calls[0] -notlike "$action -e --id Git.Git *") { throw 'Unexpected Git arguments' }
  if ($script:calls[1] -notlike "$action -e --id AT&T.GlobalNetworkClient *") { throw 'Incorrect package quoting' }
}
