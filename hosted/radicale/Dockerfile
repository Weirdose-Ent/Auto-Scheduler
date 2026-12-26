FROM python:3.13-alpine
RUN pip install --no-cache-dir radicale==3.9.4 && adduser -D -u 1000 radicale && mkdir /data && chown radicale /data
COPY config /etc/radicale/config
USER radicale
EXPOSE 5232
CMD ["radicale", "--config", "/etc/radicale/config"]
