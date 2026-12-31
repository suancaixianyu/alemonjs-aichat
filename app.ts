if (process.argv.includes('--jsxp')) {
  const { createServer } = await import('jsxp');
  await createServer();
} else if (process.argv.includes('--view')) {
  const { createPanelServer } = await import('./src/panel/server');
  await createPanelServer();
} else {
  const { start } = await import('alemonjs');
  const port = process.env.ALEMON_PORT || process.env.port;
  start({ input: 'src/index.ts', ...(port ? { port: Number(port) } : {}) });
}

export {};
