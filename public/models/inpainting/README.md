# Local background inpainting

Auto-fill uses the [MI-GAN-512 Places2 ONNX pipeline](https://github.com/Picsart-AI-Research/MI-GAN#for-developers) from Picsart AI Research, distributed under the [MIT license](./LICENSE).

The two binary assets, in numeric order, are the unmodified bytes of [migan_pipeline_v2.onnx](https://huggingface.co/andraniksargsyan/migan/blob/406830d0fa60666da0071c342ad2fbc8f30c5c64/migan_pipeline_v2.onnx). The file is split at byte 14,039,590 to stay within the static asset size limit. Concatenating the parts produces 28,079,181 bytes with SHA-256 `6f1f3530a1a2324b19752018ce756088b07973cda8d7d890034ace5c8a48c40b`.

The browser requests these assets only when repairing a background. The worker runs inference locally and composites the repaired area onto the source photo. It can fall back to local patch synthesis if the model is unavailable.
