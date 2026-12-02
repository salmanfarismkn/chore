import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import dotenv from "dotenv";

type TestResourceConfig = {
  project: string;
  network: string;
  postgresContainer: string;
  postgresVolume: string;
  postgresPort: string;
  redisContainer: string;
  redisVolume: string;
  redisPort: string;
};

const requiredValue = (values: Record<string, string>, name: string) => {
  const value = values[name]?.trim();
  if (!value) {
    throw new Error(
      `${name} is required in backend/.env.test; generate the isolated test environment first`,
    );
  }
  return value;
};

const parsePort = (value: string, name: string) => {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error(`${name} must be a TCP port from 1024 to 65535`);
  }
  return String(port);
};

export function loadIsolatedTestEnvironment(): TestResourceConfig {
  const envFile = resolve(process.cwd(), ".env.test");
  let contents: string;
  try {
    contents = readFileSync(envFile, "utf8");
  } catch {
    throw new Error(
      "Missing backend/.env.test. Run backend/scripts/start-isolated-test-services.ps1; tests never fall back to local or production URLs.",
    );
  }

  const values = dotenv.parse(contents);
  const project = requiredValue(values, "CHORE_TEST_DOCKER_PROJECT");
  const network = requiredValue(values, "CHORE_TEST_DOCKER_NETWORK");
  const postgresContainer = requiredValue(
    values,
    "CHORE_TEST_POSTGRES_CONTAINER",
  );
  const postgresVolume = requiredValue(values, "CHORE_TEST_POSTGRES_VOLUME");
  const redisContainer = requiredValue(values, "CHORE_TEST_REDIS_CONTAINER");
  const redisVolume = requiredValue(values, "CHORE_TEST_REDIS_VOLUME");
  const postgresPassword = requiredValue(
    values,
    "CHORE_TEST_POSTGRES_PASSWORD",
  );
  const redisPassword = requiredValue(values, "CHORE_TEST_REDIS_PASSWORD");
  if (values.RUN_RATE_LIMIT_REDIS_INTEGRATION !== "1") {
    throw new Error(
      "RUN_RATE_LIMIT_REDIS_INTEGRATION=1 is required in backend/.env.test",
    );
  }
  const postgresPort = parsePort(
    requiredValue(values, "CHORE_TEST_POSTGRES_PORT"),
    "CHORE_TEST_POSTGRES_PORT",
  );
  const redisPort = parsePort(
    requiredValue(values, "CHORE_TEST_REDIS_PORT"),
    "CHORE_TEST_REDIS_PORT",
  );

  const suffix = project.startsWith("chore-a113r-validation-")
    ? project.slice("chore-a113r-validation-".length)
    : "";
  if (
    !suffix ||
    network !== `chore-a113r-validation-network-${suffix}` ||
    postgresContainer !== `chore-a113r-postgres-${suffix}` ||
    redisContainer !== `chore-a113r-redis-${suffix}` ||
    postgresVolume !== `chore_a113r_pgdata_${suffix}` ||
    redisVolume !== `chore_a113r_redisdata_${suffix}`
  ) {
    throw new Error(
      "Test Docker resource names must use the Chore A.11.3-R prefix",
    );
  }

  if (
    process.env.NODE_ENV === "production" ||
    values.NODE_ENV === "production"
  ) {
    throw new Error(
      "Backend tests refuse production environment configuration",
    );
  }

  const databaseUrl = `postgresql://chore_test:${encodeURIComponent(postgresPassword)}@127.0.0.1:${postgresPort}/chore_test`;
  const redisUrl = `redis://:${encodeURIComponent(redisPassword)}@127.0.0.1:${redisPort}/0`;
  process.env.NODE_ENV = "test";
  process.env.TEST_DATABASE_URL = databaseUrl;
  process.env.TEST_REDIS_URL = redisUrl;
  process.env.DATABASE_URL = databaseUrl;
  process.env.REDIS_URL = redisUrl;
  process.env.OIDC_TEST_REDIS_URL = redisUrl;
  process.env.RATE_LIMIT_TEST_REDIS_URL = redisUrl;
  process.env.TEST_POSTGRES_PORT = postgresPort;
  process.env.TEST_REDIS_PORT = redisPort;
  process.env.TEST_DOCKER_PROJECT = project;
  process.env.TEST_DOCKER_NETWORK = network;
  process.env.TEST_POSTGRES_CONTAINER = postgresContainer;
  process.env.TEST_POSTGRES_VOLUME = postgresVolume;
  process.env.TEST_REDIS_CONTAINER = redisContainer;
  process.env.TEST_REDIS_VOLUME = redisVolume;
  process.env.RUN_RATE_LIMIT_REDIS_INTEGRATION = "1";
  process.env.A101_MULTI_PROCESS_TEST ??= "0";

  return {
    project,
    network,
    postgresContainer,
    postgresVolume,
    postgresPort,
    redisContainer,
    redisVolume,
    redisPort,
  };
}

type InspectedContainer = {
  Id: string;
  Name: string;
  Config: {
    Image: string;
    Labels: Record<string, string>;
  };
  State: {
    Status: string;
  };
  HostConfig: {
    PortBindings: Record<string, { HostIp: string; HostPort: string }[] | null>;
  };
  NetworkSettings: {
    Networks: Record<string, unknown>;
  };
  Mounts: {
    Type: string;
    Name: string;
    Destination: string;
  }[];
};

const dockerInspect = <T>(kind: string, name: string): T => {
  try {
    const output = execFileSync("docker", ["inspect", name], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return JSON.parse(output)[0] as T;
  } catch {
    throw new Error(
      `Required isolated test ${kind} '${name}' is unavailable; start it with backend/scripts/start-isolated-test-services.ps1`,
    );
  }
};

const assertTestContainer = (
  container: InspectedContainer,
  config: TestResourceConfig,
  expected: {
    name: string;
    service: string;
    image: string;
    portKey: string;
    hostPort: string;
    volume: string;
    destination: string;
  },
) => {
  const networks = Object.keys(container.NetworkSettings.Networks);
  const ports = container.HostConfig.PortBindings[expected.portKey];
  if (
    container.State.Status !== "running" ||
    container.Name !== `/${expected.name}` ||
    container.Config.Image !== expected.image ||
    container.Config.Labels["com.docker.compose.project"] !== config.project ||
    container.Config.Labels["com.docker.compose.service"] !==
      expected.service ||
    networks.length !== 1 ||
    networks[0] !== config.network ||
    ports?.length !== 1 ||
    ports[0]?.HostIp !== "127.0.0.1" ||
    ports[0]?.HostPort !== expected.hostPort ||
    !container.Mounts.some(
      (mount) =>
        mount.Type === "volume" &&
        mount.Name === expected.volume &&
        mount.Destination === expected.destination,
    )
  ) {
    throw new Error(
      `Test ${expected.service} container does not match the isolated Compose project`,
    );
  }
};

export function verifyIsolatedTestInfrastructure(config: TestResourceConfig) {
  const postgres = dockerInspect<InspectedContainer>(
    "PostgreSQL container",
    config.postgresContainer,
  );
  const redis = dockerInspect<InspectedContainer>(
    "Redis container",
    config.redisContainer,
  );

  assertTestContainer(postgres, config, {
    name: config.postgresContainer,
    service: "postgres",
    image: "postgres:16",
    portKey: "5432/tcp",
    hostPort: config.postgresPort,
    volume: config.postgresVolume,
    destination: "/var/lib/postgresql/data",
  });
  assertTestContainer(redis, config, {
    name: config.redisContainer,
    service: "redis",
    image: "redis:7",
    portKey: "6379/tcp",
    hostPort: config.redisPort,
    volume: config.redisVolume,
    destination: "/data",
  });

  const network = dockerInspect<{
    Name: string;
    Internal: boolean;
    Labels: Record<string, string>;
  }>("test network", config.network);
  if (
    network.Name !== config.network ||
    network.Internal !== false ||
    network.Labels["com.docker.compose.project"] !== config.project
  ) {
    throw new Error(
      "Test network is not the expected isolated Compose network",
    );
  }

  for (const volumeName of [config.postgresVolume, config.redisVolume]) {
    const volume = dockerInspect<{
      Name: string;
      Labels: Record<string, string>;
    }>("test volume", volumeName);
    if (
      volume.Name !== volumeName ||
      volume.Labels["com.docker.compose.project"] !== config.project
    ) {
      throw new Error(`Test volume '${volumeName}' is not isolated`);
    }
  }
}

export function readTestMigrationJournal() {
  return JSON.parse(
    readFileSync(
      resolve(process.cwd(), "src/db/migrations/meta/_journal.json"),
      "utf8",
    ),
  ) as { entries: unknown[] };
}
