-- Expose the JWT secret + expiry to the database (used by PostgREST GUCs and
-- any SECURITY DEFINER helpers). Runs once on a fresh volume.
\set jwt_secret `echo "$JWT_SECRET"`
\set jwt_exp `echo "$JWT_EXPIRY"`

ALTER DATABASE postgres SET "app.settings.jwt_secret" TO :'jwt_secret';
ALTER DATABASE postgres SET "app.settings.jwt_exp" TO :'jwt_exp';
