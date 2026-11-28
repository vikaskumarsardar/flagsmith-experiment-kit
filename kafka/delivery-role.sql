-- Least-privilege Postgres role for Flagsmith's warehouse-delivery service (Flagsmith/warehouse-delivery README):
-- it reads connection targets from the `experimentation_delivery_connections` view and records each
-- connection's delivery status in `experimentation_warehousedeliverystatus`. Idempotent.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'warehouse_delivery') THEN
    CREATE ROLE warehouse_delivery WITH LOGIN;
  END IF;
END
$$;
ALTER ROLE warehouse_delivery WITH LOGIN PASSWORD :'delivery_password';
GRANT CONNECT ON DATABASE :"db_name" TO warehouse_delivery;
GRANT USAGE ON SCHEMA public TO warehouse_delivery;
GRANT SELECT ON experimentation_delivery_connections TO warehouse_delivery;
GRANT SELECT, INSERT, UPDATE ON experimentation_warehousedeliverystatus TO warehouse_delivery;
