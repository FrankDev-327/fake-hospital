# The fake-hospital load test: k6 with its scripts and report libraries baked in (same setup as
# fake-alzura). Libraries are pinned and downloaded at build time, so the test needs no internet.
FROM grafana/k6:2.3.0

WORKDIR /scripts

ADD --chmod=644 https://jslib.k6.io/k6-summary/0.1.0/index.js lib/vendor/k6-summary.js
ADD --chmod=644 https://raw.githubusercontent.com/benc-uk/k6-reporter/3.0.4/dist/bundle.js lib/vendor/k6-reporter.js

COPY main.js ./
COPY lib/*.js lib/
COPY scenarios/ scenarios/

# Live metrics -> Prometheus (remote write); reports -> /results (mounted folder).
ENTRYPOINT ["k6"]
CMD ["run", "--out", "experimental-prometheus-rw", "main.js"]
