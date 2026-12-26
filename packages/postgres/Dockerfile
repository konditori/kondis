ARG PG_MAJOR=18

FROM postgres:${PG_MAJOR}

ARG PG_MAJOR
ARG VECTORCHORD_TAG=1.5.0
ARG TARGETARCH

ENV KONDIS_DB_STORAGE_TYPE=SSD

# Kondis no longer uses VectorChord (see the DropVectorChord migration). The image keeps it only so that a backup from
# before that migration, which creates the extension, can still be restored. Remove it once every database has run it.
#
# PostgreSQL 17 and its extensions are here for kondis-upgrade.sh, which upgrades a database from before PostgreSQL 18.

RUN apt-get update && \
    apt-get install -y openssl wget && \
    DEB_ARCH="${TARGETARCH:-$(dpkg --print-architecture)}" && \
    for major in 17 "${PG_MAJOR}"; do \
      wget -nv -O "/tmp/vchord-${major}.deb" "https://github.com/pgsty/vchord/releases/download/${VECTORCHORD_TAG}/postgresql-${major}-vchord_${VECTORCHORD_TAG#"v"}-1_${DEB_ARCH}.deb" && \
      apt-get install -y "/tmp/vchord-${major}.deb" "postgresql-${major}-pgvector" "postgresql-${major}-postgis-3" "postgresql-${major}-postgis-3-scripts" || exit 1; \
    done && \
    rm -f /tmp/vchord-*.deb && \
    apt-get remove -y wget && \
    apt-get autoremove -y && \
    apt-get clean -y && \
    rm -rf /var/lib/apt/lists/*

RUN chmod 1777 /etc/postgresql

COPY postgresql.hdd.conf postgresql.ssd.conf /var/postgresql-conf-tpl/
COPY kondis-backup.sh kondis-docker-entrypoint.sh kondis-upgrade.sh healthcheck.sh set-env.sh /usr/local/bin/
# Testcontainers builds without BuildKit, which COPY --chmod needs.
COPY initdb/ /docker-entrypoint-initdb.d/
RUN chmod 755 /docker-entrypoint-initdb.d/*.sh

HEALTHCHECK --interval=5m --start-interval=1s --start-period=5m CMD /usr/local/bin/healthcheck.sh

ENTRYPOINT ["/usr/local/bin/kondis-docker-entrypoint.sh"]

CMD ["postgres", "-c", "config_file=/etc/postgresql/postgresql.conf"]
