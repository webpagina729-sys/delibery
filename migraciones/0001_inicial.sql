
CREATE TABLE IF NOT EXISTS deliverys (
  id TEXT PRIMARY KEY,
  telefono TEXT NOT NULL UNIQUE,
  clave_hash TEXT NOT NULL,
  clave_sal TEXT NOT NULL,
  sesion_v INTEGER NOT NULL DEFAULT 1,
  nombre TEXT NOT NULL,
  foto TEXT NOT NULL DEFAULT '',
  ciudad TEXT NOT NULL,
  ciudad_clave TEXT NOT NULL,
  provincia TEXT NOT NULL DEFAULT '',
  vehiculo TEXT NOT NULL DEFAULT 'moto',
  bio TEXT NOT NULL DEFAULT '',
  manana INTEGER NOT NULL DEFAULT 0,
  tarde INTEGER NOT NULL DEFAULT 0,
  noche INTEGER NOT NULL DEFAULT 0,
  siempre INTEGER NOT NULL DEFAULT 0,
  desde TEXT NOT NULL DEFAULT '',
  hasta TEXT NOT NULL DEFAULT '',
  disponible INTEGER NOT NULL DEFAULT 1,
  entregas INTEGER NOT NULL DEFAULT 0,
  tiempo_total INTEGER NOT NULL DEFAULT 0,
  creado INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS deliverys_ciudad ON deliverys (ciudad_clave, disponible);

CREATE TABLE IF NOT EXISTS vinculos (
  id TEXT PRIMARY KEY,
  negocio_id TEXT NOT NULL,
  negocio_uid TEXT NOT NULL DEFAULT '',
  negocio_nombre TEXT NOT NULL,
  negocio_ciudad TEXT NOT NULL,
  negocio_ciudad_clave TEXT NOT NULL,
  negocio_provincia TEXT NOT NULL DEFAULT '',
  negocio_telefono TEXT NOT NULL DEFAULT '',
  negocio_direccion TEXT NOT NULL DEFAULT '',
  telefono TEXT NOT NULL,
  delivery_id TEXT,
  codigo_hash TEXT NOT NULL,
  codigo_vence INTEGER NOT NULL,
  precio_viaje INTEGER NOT NULL,
  estado TEXT NOT NULL,
  creado INTEGER NOT NULL,
  activado INTEGER
);
CREATE INDEX IF NOT EXISTS vinculos_negocio ON vinculos (negocio_id, estado);
CREATE INDEX IF NOT EXISTS vinculos_tel ON vinculos (telefono, estado);
CREATE INDEX IF NOT EXISTS vinculos_delivery ON vinculos (delivery_id, estado);

CREATE TABLE IF NOT EXISTS pedidos (
  id TEXT PRIMARY KEY,
  vinculo_id TEXT NOT NULL,
  negocio_id TEXT NOT NULL,
  origen TEXT NOT NULL,
  externo TEXT NOT NULL,
  estado TEXT NOT NULL,
  cliente TEXT NOT NULL,
  items TEXT NOT NULL,
  total INTEGER NOT NULL DEFAULT 0,
  precio_viaje INTEGER NOT NULL,
  creado INTEGER NOT NULL,
  preparando_en INTEGER NOT NULL,
  en_camino_en INTEGER,
  entregado_en INTEGER,
  UNIQUE (origen, externo)
);
CREATE INDEX IF NOT EXISTS pedidos_vinculo ON pedidos (vinculo_id, estado);

CREATE TABLE IF NOT EXISTS calificaciones (
  id TEXT PRIMARY KEY,
  delivery_id TEXT NOT NULL,
  negocio_id TEXT NOT NULL,
  negocio_nombre TEXT NOT NULL,
  estrellas INTEGER NOT NULL,
  texto TEXT NOT NULL DEFAULT '',
  creado INTEGER NOT NULL,
  UNIQUE (delivery_id, negocio_id)
);

CREATE TABLE IF NOT EXISTS avisos (
  id TEXT PRIMARY KEY,
  delivery_id TEXT NOT NULL,
  tipo TEXT NOT NULL,
  texto TEXT NOT NULL,
  enlace TEXT NOT NULL DEFAULT '',
  leido INTEGER NOT NULL DEFAULT 0,
  creado INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS avisos_delivery ON avisos (delivery_id, creado);

CREATE TABLE IF NOT EXISTS push (
  endpoint TEXT PRIMARY KEY,
  delivery_id TEXT NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  creado INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS push_delivery ON push (delivery_id);

CREATE TABLE IF NOT EXISTS intentos (
  clave TEXT PRIMARY KEY,
  n INTEGER NOT NULL,
  hasta INTEGER NOT NULL
);
