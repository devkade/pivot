# Downscale images in the Executor's `read`

Status: needs-triage
Type: task

## What

Create the Built-in Executor's `read` with pi-durable's image support (`@earendil-works/pi-durable/images/node`, as Pots does: `createReadTool({ images: createNodePhotonImages() })`), so a large screenshot reaches the model at a size it accepts.

## Acceptance

A test reads a large PNG with the fake model and the tool result carries one image within the model's limit and no error text. The image processor runs once per process.
