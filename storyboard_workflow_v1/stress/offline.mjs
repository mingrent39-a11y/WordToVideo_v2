import '../offline-test.mjs';

// npm runs this command through cmd.exe on Windows. Keep the test environment
// local to Node and its children, including the media probes.
process.env.WTV_OFFLINE_STRESS='1';
