const Docker = require('dockerode');
const fs = require('fs');

const socketPath = process.env.DOCKER_SOCKET || '/var/run/docker.sock';
const isSocketAvailable = fs.existsSync(socketPath);

const docker = process.env.DOCKER_HOST
  ? new Docker()
  : new Docker({ socketPath });

module.exports = { docker, isSocketAvailable };
