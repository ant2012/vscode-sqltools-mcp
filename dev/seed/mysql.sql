-- Sample "shop" schema for local testing (MySQL).
USE shop;
-- The init script runs the mysql client with latin1; this file is UTF-8.
SET NAMES utf8mb4;

CREATE TABLE customers (
  id          INT AUTO_INCREMENT PRIMARY KEY,
  name        VARCHAR(100) NOT NULL,
  email       VARCHAR(200) NOT NULL UNIQUE,
  country     CHAR(2) NOT NULL,
  created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) CHARACTER SET utf8mb4;

CREATE TABLE products (
  id          INT AUTO_INCREMENT PRIMARY KEY,
  sku         VARCHAR(20) NOT NULL UNIQUE,
  name        VARCHAR(100) NOT NULL,
  category    VARCHAR(50) NOT NULL,
  price       DECIMAL(10,2) NOT NULL
) CHARACTER SET utf8mb4;

CREATE TABLE orders (
  id           INT AUTO_INCREMENT PRIMARY KEY,
  customer_id  INT NOT NULL,
  status       ENUM('new','paid','shipped','cancelled') NOT NULL,
  ordered_at   DATETIME NOT NULL,
  FOREIGN KEY (customer_id) REFERENCES customers(id),
  INDEX orders_customer_idx (customer_id)
);

CREATE TABLE order_items (
  order_id    INT NOT NULL,
  product_id  INT NOT NULL,
  quantity    INT NOT NULL,
  unit_price  DECIMAL(10,2) NOT NULL,
  PRIMARY KEY (order_id, product_id),
  FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE,
  FOREIGN KEY (product_id) REFERENCES products(id)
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
WITH RECURSIVE g(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM g WHERE n < 200)
SELECT 1 + (n % 5),
       ELT(1 + (n % 4), 'new', 'paid', 'shipped', 'cancelled'),
       NOW() - INTERVAL (n * 43) HOUR
FROM g;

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
