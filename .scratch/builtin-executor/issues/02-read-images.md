# Downscale images in the Executor's `read`

Status: resolved
Type: task

## What

Create the Built-in Executor's `read` with pi-durable's image support (`@earendil-works/pi-durable/images/node`, as Pots does: `createReadTool({ images: createNodePhotonImages() })`), so a large screenshot reaches the model at a size it accepts.

## Acceptance

A test reads a large PNG with the fake model and the tool result carries one image within the model's limit and no error text. The image processor runs once per process.

## Answer

Shipped. `BuiltinExecutorOptions.images` takes a Durable `ImageProcessor`; the built-in extension passes it to `createReadTool({ images })`, and the host creates it once per process with `createNodePhotonImages()` in `main.ts` (`executors.builtin.images: false` turns it off, default on).

Proved in `builtin-resources.test.ts`: a 2100x2100 PNG read through the Executor with the fake model comes back as exactly one image content part and no error text, so the processor resized it under Durable's 2000 px limit. The same test also shows an absolute path outside the Ticket's cwd is readable.

`npm run test:unit` 801 passed; the image case takes about 0.5 s because Photon's WebAssembly runs in its worker.
