.PHONY: help install dev test build check smoke up down logs migrate admin-promote

EMAIL ?=

help:
	@printf "Targets: install dev test build check smoke up down logs migrate admin-promote EMAIL=you@example.com\n"

install:
	npm install

dev:
	docker compose up -d db
	npm run dev

test:
	npm test

build:
	npm run build

check: test build
	npm audit
	docker compose config --quiet
	docker compose build app

smoke:
	docker compose up --build -d --wait
	curl --fail --retry 10 --retry-connrefused --retry-delay 2 http://localhost:8001/api/health

up:
	docker compose up --build -d

down:
	docker compose down

logs:
	docker compose logs -f app db

migrate:
	npm run db:migrate

admin-promote:
	@test -n "$(EMAIL)" || (echo "Usage: make admin-promote EMAIL=you@example.com"; exit 1)
	npm run admin:promote -- "$(EMAIL)"
