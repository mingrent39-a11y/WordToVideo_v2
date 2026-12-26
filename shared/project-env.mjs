import { loadEnvFile } from 'node:process';
import { fileURLToPath } from 'node:url';
import './media-env.mjs';

try {
  if (process.env.WTV_SKIP_DOTENV !== '1') loadEnvFile(fileURLToPath(new URL('../.env', import.meta.url)));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
