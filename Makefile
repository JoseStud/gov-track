.PHONY: up down logs test migrate web-dev

up:
	docker compose up -d --build

down:
	docker compose down

logs:
	docker compose logs -f --tail=100

migrate:
	docker compose exec -T postgres psql -U $${POSTGRES_USER:-congreso} -d $${POSTGRES_DB:-congreso_watch} -f /docker-entrypoint-initdb.d/001_init.sql

test:
	docker build --target test -t congreso-watch-extractor-test services/extractor
	docker run --rm congreso-watch-extractor-test
	cd web && npm test

web-dev:
	cd web && npm run dev
