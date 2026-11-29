import crypto from 'node:crypto';
import { config } from '../config.js';

// Store an HMAC of the IP instead of the raw IP: still lets us group abuse by source,
// but a leaked database doesn't expose users' IP addresses.
export const hashIp = (ip) =>
  crypto.createHmac('sha256', config.tokenSecret).update(String(ip || '')).digest('hex').slice(0, 32);
