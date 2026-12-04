// The native launcher drains stdout/stderr and closes stdin to request shutdown.
// If it disappears, the readers can close before the last shutdown log is written.
if (
  ['serve', 'serve-setup', 'serve-worker', 'serve-setup-worker', '--supervised'].includes(
    process.argv[2],
  )
) {
  const onLogError = (error) => {
    if (error.code !== 'EPIPE') throw error;
  };
  process.stdout.on('error', onLogError);
  process.stderr.on('error', onLogError);
}
