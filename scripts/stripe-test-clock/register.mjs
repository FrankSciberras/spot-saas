// Installs ./loader.mjs so the app's TypeScript billing code runs in plain Node.
import { register } from 'node:module';

register('./loader.mjs', import.meta.url);
