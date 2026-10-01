.PHONY: up down logs test test-workflows test-database migrate web-dev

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
	$(MAKE) test-workflows
	cd web && npm test
	cd web && npm run build
	$(MAKE) test-database

test-workflows:
	node --test n8n/tests/*.test.js

test-database:
	node scripts/test-database.js --n8n

web-dev:
	cd web && npm run dev
