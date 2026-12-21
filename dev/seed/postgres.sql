-- Sample "shop" schema for local testing (PostgreSQL), the same data as mysql.sql.

CREATE TABLE customers (
  id          SERIAL PRIMARY KEY,
  name        VARCHAR(100) NOT NULL,
  email       VARCHAR(200) NOT NULL UNIQUE,
  country     CHAR(2) NOT NULL,
  created_at  TIMESTAMP NOT NULL DEFAULT now()
);

CREATE TABLE products (
  id          SERIAL PRIMARY KEY,
  sku         VARCHAR(20) NOT NULL UNIQUE,
  name        VARCHAR(100) NOT NULL,
  category    VARCHAR(50) NOT NULL,
  price       NUMERIC(10,2) NOT NULL
);

CREATE TYPE order_status AS ENUM ('new', 'paid', 'shipped', 'cancelled');

CREATE TABLE orders (
  id           SERIAL PRIMARY KEY,
  customer_id  INT NOT NULL REFERENCES customers(id),
  status       order_status NOT NULL,
  ordered_at   TIMESTAMP NOT NULL
);
CREATE INDEX orders_customer_idx ON orders (customer_id);

CREATE TABLE order_items (
  order_id    INT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id  INT NOT NULL REFERENCES products(id),
  quantity    INT NOT NULL,
  unit_price  NUMERIC(10,2) NOT NULL,
  PRIMARY KEY (order_id, product_id)
);

INSERT INTO customers (name, email, country) VALUES
  ('Alice Johnson', 'alice@example.com', 'US'),
  ('Boris Petrov',  'boris@example.com', 'RU'),
  ('Chen Wei',      'chen@example.com',  'CN'),
  ('Dana Schmidt',  'dana@example.com',  'DE'),
  ('Elena García',  'elena@example.com', 'ES');

INSERT INTO products (sku, name, category, price) VALUES
  ('KB-01', 'Mechanical keyboard', 'Peripherals', 89.00),
  ('MS-01', 'Wireless mouse',      'Peripherals', 29.50),
  ('MN-27', '27" monitor',         'Displays',   249.99),
  ('HD-01', 'USB-C hub',           'Accessories', 39.90),
  ('CB-02', 'HDMI cable 2m',       'Accessories',  9.99);

-- 200 orders spread over the last year, with 1–3 items each.
INSERT INTO orders (customer_id, status, ordered_at)
SELECT 1 + (n % 5),
       (ARRAY['new', 'paid', 'shipped', 'cancelled'])[1 + (n % 4)]::order_status,
       now() - make_interval(hours => n * 43)
FROM generate_series(1, 200) AS n;

INSERT INTO order_items (order_id, product_id, quantity, unit_price)
SELECT o.id, p.id, 1 + ((o.id + p.id) % 3), p.price
FROM orders o
JOIN products p ON p.id BETWEEN 1 + (o.id % 5) AND 1 + (o.id % 5) + (o.id % 3)
WHERE p.id <= 5;

CREATE VIEW customer_revenue AS
SELECT c.id, c.name, c.country,
       COUNT(DISTINCT o.id)                         AS orders,
       COALESCE(SUM(i.quantity * i.unit_price), 0)  AS revenue
FROM customers c
LEFT JOIN orders o      ON o.customer_id = c.id AND o.status <> 'cancelled'
LEFT JOIN order_items i ON i.order_id = o.id
GROUP BY c.id, c.name, c.country;
