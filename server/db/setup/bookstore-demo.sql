-- Bookstore demo database: a second, unrelated dataset to try "Connect a database".
--
-- Run as a superuser:
--   psql -U postgres -d postgres -c "CREATE DATABASE bookstore_demo"
--   psql -U postgres -d bookstore_demo -v reader_password='choose-a-password' -f db/setup/bookstore-demo.sql
--
-- Then connect from the app with:
--   postgres://bookstore_reader:<password>@localhost:5432/bookstore_demo
--
-- Data is generated with a fixed random seed, so every run produces the same rows.

\set ON_ERROR_STOP on

BEGIN;

DROP TABLE IF EXISTS order_items, orders, customers, books, authors CASCADE;
DROP TYPE IF EXISTS genre;

CREATE TYPE genre AS ENUM ('fiction', 'mystery', 'sci-fi', 'fantasy', 'romance', 'history', 'science', 'biography');

CREATE TABLE authors (
  author_id serial PRIMARY KEY,
  name      text NOT NULL,
  country   text NOT NULL
);

CREATE TABLE books (
  book_id        serial PRIMARY KEY,
  title          text NOT NULL,
  author_id      int NOT NULL REFERENCES authors (author_id),
  genre          genre NOT NULL,
  price          numeric(6, 2) NOT NULL CHECK (price > 0),
  published_year int NOT NULL
);

CREATE TABLE customers (
  customer_id serial PRIMARY KEY,
  name        text NOT NULL,
  city        text NOT NULL,
  signed_up   date NOT NULL
);

CREATE TABLE orders (
  order_id    serial PRIMARY KEY,
  customer_id int NOT NULL REFERENCES customers (customer_id),
  ordered_at  timestamptz NOT NULL,
  status      text NOT NULL CHECK (status IN ('delivered', 'shipped', 'cancelled'))
);

CREATE TABLE order_items (
  order_id   int NOT NULL REFERENCES orders (order_id),
  book_id    int NOT NULL REFERENCES books (book_id),
  quantity   int NOT NULL CHECK (quantity > 0),
  unit_price numeric(6, 2) NOT NULL,
  PRIMARY KEY (order_id, book_id)
);

SELECT setseed(0.42);

-- 40 authors
INSERT INTO authors (name, country)
SELECT (ARRAY['Ada','Ben','Chloe','Dev','Elena','Farah','Gus','Hana','Ivan','Jun'])[1 + floor(random() * 10)::int]
       || ' ' ||
       (ARRAY['Okafor','Silva','Nakamura','Novak','Haddad','Larsen','Moreau','Kapoor','Reyes','Walsh'])[1 + floor(random() * 10)::int],
       (ARRAY['India','USA','UK','Japan','Brazil','France','Nigeria','Germany'])[1 + floor(random() * 8)::int]
  FROM generate_series(1, 40);

-- 300 books
INSERT INTO books (title, author_id, genre, price, published_year)
SELECT 'The ' ||
       (ARRAY['Silent','Hidden','Last','Golden','Broken','Distant','Burning','Secret','Quiet','Wild'])[1 + floor(random() * 10)::int]
       || ' ' ||
       (ARRAY['River','Garden','Empire','Signal','Orchard','Harbor','Atlas','Lantern','Winter','Machine'])[1 + floor(random() * 10)::int]
       || ' ' || n,
       1 + floor(random() * 40)::int,
       (enum_range(NULL::genre))[1 + floor(random() * 8)::int],
       round((5 + random() * 35)::numeric, 2),
       1990 + floor(random() * 36)::int
  FROM generate_series(1, 300) AS n;

-- 500 customers
INSERT INTO customers (name, city, signed_up)
SELECT (ARRAY['Asha','Liam','Mei','Noah','Olga','Pedro','Quinn','Rosa','Sam','Tara'])[1 + floor(random() * 10)::int]
       || ' ' ||
       (ARRAY['Brown','Garcia','Ito','Khan','Lopez','Meyer','Patel','Rossi','Smith','Zhang'])[1 + floor(random() * 10)::int],
       (ARRAY['Mumbai','London','Austin','Berlin','Lagos','Osaka','Lisbon','Toronto'])[1 + floor(random() * 8)::int],
       date '2023-01-01' + floor(random() * 700)::int
  FROM generate_series(1, 500);

-- 6,000 orders over 2024–2025, busier towards December
INSERT INTO orders (customer_id, ordered_at, status)
SELECT 1 + floor(random() * 500)::int,
       timestamptz '2024-01-01 00:00:00+00'
         + make_interval(days => floor(power(random(), 0.85) * 730)::int, secs => floor(random() * 86400)::int),
       (ARRAY['delivered','delivered','delivered','delivered','shipped','cancelled'])[1 + floor(random() * 6)::int]
  FROM generate_series(1, 6000);

-- 1–4 different books per order
INSERT INTO order_items (order_id, book_id, quantity, unit_price)
SELECT o.order_id, b.book_id, 1 + floor(random() * 3)::int, b.price
  FROM orders o
  CROSS JOIN LATERAL (
    SELECT book_id, price FROM books
     ORDER BY random() + o.order_id * 0  -- re-evaluated per order
     LIMIT 1 + floor(random() * 4)::int
  ) b;

COMMIT;

ANALYZE;

-- Read-only login for the app (created once; password from -v reader_password=...)
SELECT format('CREATE ROLE bookstore_reader LOGIN PASSWORD %L', :'reader_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'bookstore_reader')
\gexec

SELECT format('GRANT CONNECT ON DATABASE %I TO bookstore_reader', current_database())
\gexec
GRANT USAGE ON SCHEMA public TO bookstore_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO bookstore_reader;

SELECT (SELECT count(*) FROM authors) AS authors,
       (SELECT count(*) FROM books) AS books,
       (SELECT count(*) FROM customers) AS customers,
       (SELECT count(*) FROM orders) AS orders,
       (SELECT count(*) FROM order_items) AS order_items;
