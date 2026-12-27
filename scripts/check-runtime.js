import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 13)) {
  console.error(`Se requiere Node.js >=22.13.0; versión detectada: ${process.versions.node}.`);
  process.exit(1);
}

function run(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8' });
  if (result.error) {
    throw new Error(`${command} no está disponible en PATH: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(`${command} terminó con código ${result.status}: ${result.stderr.trim()}`);
  }
  return result.stdout + result.stderr;
}

try {
  for (const dependency of ['nsfwjs', '@tensorflow/tfjs']) {
    require.resolve(dependency);
  }
  run('ffprobe', ['-version']);
  const encoders = run('ffmpeg', ['-hide_banner', '-encoders']);
  for (const encoder of ['libwebp_anim', 'libopus']) {
    if (!encoders.includes(encoder)) {
      throw new Error(`FFmpeg no incluye el codificador requerido ${encoder}.`);
    }
  }
  console.log(`Runtime listo: Node.js ${process.versions.node}, clasificador NSFW local, FFmpeg, FFprobe, libwebp_anim y libopus.`);
} catch (error) {
  console.error(`Runtime multimedia incompleto: ${error.message}`);
  process.exit(1);
}
