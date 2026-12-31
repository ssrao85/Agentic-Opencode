"""Placeholder for azure-identity, which is left out of this image.

markitdown 0.0.2 imports DefaultAzureCredential at startup but only uses it for
Azure Document Intelligence. The real package brings in PyJWT, which has open
security findings with no fix. Newer markitdown releases make it optional but
need onnxruntime, which has no Alpine (musl) build.
"""


class DefaultAzureCredential:
    def __init__(self, *args, **kwargs):
        raise RuntimeError("Azure sign-in is not available in this image: azure-identity is not installed.")
