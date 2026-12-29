# Build from the repository root: docker build -f services/media/Dockerfile .
# One image for the API and the workers. For 3D titles add --build-arg BLENDER=5.2.6
FROM python:3.13-slim
# Mesa draws the effects on the processor when there is no graphics card.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg libegl1 libgl1 libgl1-mesa-dri libgles2 libglib2.0-0 tini \
 && rm -rf /var/lib/apt/lists/*
ARG BLENDER=""
RUN if [ -n "$BLENDER" ]; then \
      apt-get update \
      && apt-get install -y --no-install-recommends curl xz-utils libx11-6 libxi6 libxxf86vm1 libxfixes3 libxrender1 libxkbcommon0 libsm6 libice6 \
      && url="https://download.blender.org/release/Blender${BLENDER%.*}" && file="blender-$BLENDER-linux-x64.tar.xz" \
      && cd /tmp && curl -sfO "$url/$file" && curl -sf "$url/blender-$BLENDER.sha256" | grep " $file\$" | sha256sum -c - \
      && mkdir /opt/blender && tar -xJf "$file" -C /opt/blender --strip-components=1 \
      && ln -s /opt/blender/blender /usr/local/bin/blender && rm -rf "/tmp/$file" /var/lib/apt/lists/*; \
    fi
WORKDIR /app/services/media
COPY services/media/pyproject.toml services/media/constraints.txt ./
COPY services/media/streampulse_media streampulse_media
RUN pip install --no-cache-dir -c constraints.txt -e ".[s3,trace]"
COPY packages/effects /app/packages/effects
ENV EFFECTS_DIR=/app/packages/effects MEDIA_DIR=/data PYTHONUNBUFFERED=1
RUN useradd --create-home media && mkdir /data && chown media /data
USER media
VOLUME /data
EXPOSE 8200
ENTRYPOINT ["tini", "--"]
CMD ["uvicorn", "streampulse_media.api:app", "--host", "0.0.0.0", "--port", "8200"]
