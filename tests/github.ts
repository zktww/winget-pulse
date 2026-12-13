export function pull(number: number, id = 'Sample.NewApp') {
  return {
    number, state: 'open', title: `New package: ${id} version 1.0`,
    html_url: `https://github.com/microsoft/winget-pkgs/pull/${number}`,
    created_at: '2026-11-17T12:01:38Z', updated_at: '2026-11-30T08:49:02Z',
    user: { login: 'tester' }, labels: [{name: 'New-Package'}, {name: 'Validation-Completed'}]
  };
}

export function github(input: string | URL | Request): Response {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.hostname === 'cdn.winget.microsoft.com') return new Response(null, {headers: {etag:'fixture'}});
  if (url.hostname !== 'api.github.com') return new Response(null, {status: 404});
  if (url.pathname.endsWith('/pulls/482214')) return Response.json(pull(482214, 'zktww.ChatGPTInstaller'));
  if (url.pathname.endsWith('/pulls')) return Response.json([]);
  if (url.pathname === '/search/issues') return Response.json({ total_count: 0, items: [] });
  if (url.pathname === '/graphql') {
    const keys = ['totalOpen', 'validating', 'modUpdate', 'modNewPkg', 'openApproved', 'merged24h',
      'mergedNewPkg24h', 'mergedNewPkg7d', 'mergedNewPkg30d', 'opened24h', 'closedUnmerged24h'];
    for (let i = 0; i < 7; i++) keys.push('o'+i, 'cu'+i, 'm'+i, 'np'+i);
    return Response.json({ data: Object.fromEntries(keys.map(k => [k, {issueCount: 0}])) });
  }
  return new Response(null, { status: 404 });
}
