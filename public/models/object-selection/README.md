# Object selection model

Sanaa uses the quantized SlimSAM-77 image encoder and box-prompt mask decoder in a browser worker. Image pixels are processed on the device.

The worker also checks the [local U²-Net model](../background-removal/README.md) once per image. It blends the predictions only when their intersection over union is at least 0.8. If the check is unavailable or identifies a different subject, the box prediction stands on its own. Edge refinement and manual brush corrections run locally in either case.

The files are unchanged from the [Xenova SlimSAM-77 box-prompt export](https://huggingface.co/Xenova/slimsam-77-uniform/tree/9e3d7e880b079ad052bde5672938fc012177b380/onnx) and distributed under [Apache 2.0](./LICENSE). The model comes from the [SlimSAM project](https://github.com/czg1225/SlimSAM).

| File | SHA-256 |
| --- | --- |
| `vision_encoder_quantized.onnx` | `cce23c7b2e5d4f330932738fb67ba518e04b0d99ccdd1cccd22a7da4e01f2971` |
| `prompt_encoder_mask_decoder_quantized.onnx` | `6f6a3df6b607572bf9eab9f0ca77e9c79fef67ba308306e050766fe996a54aa9` |
