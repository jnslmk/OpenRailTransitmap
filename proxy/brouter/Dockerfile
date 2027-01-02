# Private BRouter sidecar container (never exposed directly to the internet).
# Build from repository root:
#   docker build -f proxy/brouter/Dockerfile .
#
# Runs on ARM64 & AMD64 using Eclipse Temurin JRE 17 and curated MIT profiles
# from shared/brouter/. Segment .rd5 files are bind-mounted read-only at /segments.

FROM eclipse-temurin:17-jre-alpine AS fetch
ARG BROUTER_VERSION=1.7.10
ARG BROUTER_ZIP_URL=https://github.com/abrensch/brouter/releases/download/v${BROUTER_VERSION}/brouter-${BROUTER_VERSION}.zip
ARG BROUTER_ZIP_SHA256=023fec3ba997758e8cd7ab9e1bae52e962af3f00b57683e3de86b84ffad01532
WORKDIR /tmp/build
RUN apk add --no-cache curl unzip \
    && curl -fLsS "${BROUTER_ZIP_URL}" -o brouter.zip \
    && echo "${BROUTER_ZIP_SHA256}  brouter.zip" | sha256sum -c - \
    && unzip -q brouter.zip -d /opt/brouter \
    && if [ ! -f /opt/brouter/brouter.jar ]; then mv /opt/brouter/brouter-*-all.jar /opt/brouter/brouter.jar; fi

FROM eclipse-temurin:17-jre-alpine
WORKDIR /opt/brouter
COPY --from=fetch /opt/brouter/brouter.jar /opt/brouter/brouter.jar
# ProfileCache expects lookups.dat in the same directory as the .brf profiles.
COPY shared/brouter/lookups.dat /profiles/lookups.dat
COPY shared/brouter/profiles/*.brf /profiles/
RUN mkdir -p /segments /profiles/custom \
    && addgroup -S brouter && adduser -S -G brouter brouter \
    && chown -R brouter:brouter /opt/brouter /profiles
USER brouter

ENV JAVA_OPTS="-Xms128m -Xmx512m -XX:+UseG1GC -DmaxRunningTime=10 -DprofileBaseDir=/profiles"
ENV BROUTER_THREADS=4
EXPOSE 17777

ENTRYPOINT ["sh", "-c", "exec java ${JAVA_OPTS} -cp /opt/brouter/brouter.jar btools.server.RouteServer /segments /profiles /profiles/custom 17777 ${BROUTER_THREADS}"]
