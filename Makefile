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
	docker compose build extractor
	docker run --rm -e PYTHONPATH=/app -v "$(CURDIR)/services/extractor/tests:/tests:ro" --entrypoint pytest congreso-watch-extractor -p no:cacheprovider /tests
	cd web && npm test

web-dev:
	cd web && npm run dev
