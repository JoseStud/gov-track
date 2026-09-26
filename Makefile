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
	docker build --target test -t congreso-watch-extractor-test services/extractor
	docker run --rm congreso-watch-extractor-test
	cd web && npm test

web-dev:
	cd web && npm run dev
