.PHONY: up down logs test migrate web-dev

up:
	docker compose up -d --build

down:
	docker compose down

logs:
	docker compose logs -f --tail=100

migrate:
	./scripts/migrate.sh

test:
	docker compose build extractor
	docker run --rm -e PYTHONPATH=/app -v "$(CURDIR)/services/extractor/tests:/tests:ro" --entrypoint pytest congreso-watch-extractor -p no:cacheprovider /tests
	cd web && npm test

web-dev:
	cd web && npm run dev
