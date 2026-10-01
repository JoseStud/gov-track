FROM python:3.12-slim AS runtime

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
      curl \
      ffmpeg \
      ghostscript \
      ocrmypdf \
      tesseract-ocr \
      tesseract-ocr-eng \
      tesseract-ocr-spa \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.txt .
RUN pip install -r requirements.txt
COPY app ./app

RUN useradd --create-home --uid 10001 extractor \
    && chown -R extractor:extractor /app
USER extractor

EXPOSE 8099
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8099"]


# `make test` builds this stage explicitly. The suite ships in its own layer on top of
# the runtime image, so the tests exercise exactly what deploys; the final stage below
# is what Compose builds by default, and it never contains them -- nor pytest, which is
# installed here from requirements-dev.txt rather than with the runtime dependencies.
FROM runtime AS test
ENV PYTHONPATH=/app
USER root
COPY requirements-dev.txt .
RUN pip install -r requirements-dev.txt
USER extractor
COPY --chown=extractor:extractor tests ./tests
CMD ["pytest", "-p", "no:cacheprovider", "tests"]

FROM runtime
