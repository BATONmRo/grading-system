import { config } from './config.js';
import { createPlatform } from './client.js';

export const platform = createPlatform(config);
