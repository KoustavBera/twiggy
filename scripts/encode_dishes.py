"""Encode a batch of trusted dish texts on CPU. No database credentials are required."""

import json
import sys

import sentence_transformers
import torch


def main() -> None:
    config = json.load(sys.stdin)
    if sentence_transformers.__version__ != "5.7.0":
        raise RuntimeError("Install the locked embeddings extra")
    torch.set_num_threads(min(torch.get_num_threads(), 4))
    model = sentence_transformers.SentenceTransformer(
        config["id"], revision=config["revision"], device="cpu", local_files_only=True
    )
    vectors = model.encode(
        config["texts"], batch_size=64, normalize_embeddings=True, show_progress_bar=False
    )
    json.dump(vectors.tolist(), sys.stdout, allow_nan=False)


if __name__ == "__main__":
    main()
