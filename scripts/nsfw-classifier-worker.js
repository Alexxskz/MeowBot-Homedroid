import { parentPort } from 'node:worker_threads';
import * as tf from '@tensorflow/tfjs';
import * as nsfwjs from 'nsfwjs';
import sharp from 'sharp';

let modelPromise;

async function getModel() {
  if (!modelPromise) {
    modelPromise = (async () => {
      tf.enableProdMode();
      const backendReady = await tf.setBackend('cpu');
      if (!backendReady) throw new Error('TensorFlow.js no pudo activar el backend CPU.');
      await tf.ready();
      sharp.concurrency(1);
      return nsfwjs.load('MobileNetV2');
    })().catch(error => {
      modelPromise = null;
      throw error;
    });
  }
  return modelPromise;
}

async function classifyFrame(frame, model) {
  const input = Buffer.from(frame);
  let data;
  let pixels;
  let tensor;
  try {
    const decoded = await sharp(input, { limitInputPixels: 25_000_000 })
      .rotate()
      .resize({ width: 224, height: 224, fit: 'inside', withoutEnlargement: true })
      .removeAlpha()
      .toColourspace('srgb')
      .raw()
      .toBuffer({ resolveWithObject: true });
    data = decoded.data;
    const { info } = decoded;
    if (info.channels !== 3 || !info.width || !info.height) {
      throw new Error('La imagen no pudo decodificarse en RGB.');
    }
    pixels = new Uint8Array(data);
    tensor = tf.tensor3d(pixels, [info.height, info.width, 3], 'int32');
    return await model.classify(tensor, 5);
  } finally {
    tensor?.dispose();
    input.fill(0);
    data?.fill(0);
    pixels?.fill(0);
  }
}

let requestQueue = Promise.resolve();
parentPort.on('message', request => {
  requestQueue = requestQueue.then(async () => {
    try {
      const model = await getModel();
      let result;
      if (request.action === 'warm') {
        result = { status: 'ready' };
      } else if (request.action === 'classify') {
        result = [];
        try {
          for (const frame of request.frames || []) {
            result.push(await classifyFrame(frame, model));
          }
        } finally {
          for (const frame of request.frames || []) frame.fill(0);
        }
      } else {
        throw new Error('Acción del clasificador no reconocida.');
      }
      parentPort.postMessage({ id: request.id, ok: true, result });
    } catch (error) {
      parentPort.postMessage({
        id: request.id,
        ok: false,
        error: error instanceof Error ? error.message : String(error)
      });
    }
  });
});
