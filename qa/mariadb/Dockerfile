FROM mariadb:11.4

RUN install -d -m 0755 /etc/mysql/certs \
 && openssl req -x509 -newkey rsa:2048 -nodes -days 3650 \
      -subj "/CN=localhost" \
      -addext "subjectAltName=DNS:localhost,IP:127.0.0.1" \
      -keyout /etc/mysql/certs/server-key.pem \
      -out /etc/mysql/certs/server-cert.pem \
 && cp /etc/mysql/certs/server-cert.pem /etc/mysql/certs/ca.pem \
 && chown -R mysql:mysql /etc/mysql/certs \
 && chmod 600 /etc/mysql/certs/server-key.pem

COPY tls.cnf /etc/mysql/mariadb.conf.d/90-vetcare-qa-tls.cnf
