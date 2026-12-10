import http from 'http';
import { createApp } from './app';
import { env } from './config/env';
import { attachSignalingServer } from './signaling/socket';

const app = createApp();
const httpServer = http.createServer(app);

attachSignalingServer(httpServer);

httpServer.listen(env.port, () => {
  console.log(`[Backend] Server running on http://localhost:${env.port}`);
  console.log(`[Signaling] Socket.IO WebRTC signaling attached`);
});
