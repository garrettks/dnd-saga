.PHONY: setup db-up db-down db-reset dev-backend dev-frontend install

# First-time setup: copy env files and install dependencies
setup:
	@cp -n backend/.env.example backend/.env || true
	@cp -n frontend/.env.local.example frontend/.env.local || true
	cd backend && npm install
	cd frontend && npm install
	@echo ""
	@echo "Setup complete. To start developing:"
	@echo "  1. make db-up          (start Postgres + Redis)"
	@echo "  2. make dev-backend    (in one terminal)"
	@echo "  3. make dev-frontend   (in another terminal)"

# Start the database containers
db-up:
	docker compose up -d
	@echo "Waiting for Postgres to be ready..."
	@until docker compose exec postgres pg_isready -U dnd -d dnd_saga > /dev/null 2>&1; do sleep 1; done
	@echo "Database ready at postgresql://dnd:dnd@localhost:5432/dnd_saga"

# Stop containers (keeps data volume)
db-down:
	docker compose down

# Destroy data volume and recreate — re-runs migrations from scratch
db-reset:
	docker compose down -v
	docker compose up -d
	@echo "Waiting for Postgres to re-initialize..."
	@until docker compose exec postgres pg_isready -U dnd -d dnd_saga > /dev/null 2>&1; do sleep 1; done
	@echo "Database reset and migrations applied."

install:
	cd backend && npm install
	cd frontend && npm install

dev-backend:
	cd backend && npm run dev

dev-frontend:
	cd frontend && npm run dev
