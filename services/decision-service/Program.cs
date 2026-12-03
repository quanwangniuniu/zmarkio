using DecisionService.Decisions;
using DecisionService.Decisions.Relationships;
using Microsoft.AspNetCore.Diagnostics.HealthChecks;
using Microsoft.Extensions.Diagnostics.HealthChecks;
using Npgsql;
using System.Text.Json.Serialization;

var builder = WebApplication.CreateBuilder(args);

builder.Services
    .AddControllers()
    .AddJsonOptions(options =>
    {
        options.JsonSerializerOptions.Converters.Add(new JsonStringEnumConverter());
    });
var healthChecks = builder.Services.AddHealthChecks();

builder.Services.AddOptions<DjangoJwtOptions>()
    .Configure(options =>
    {
        options.SigningKey =
            builder.Configuration["DJANGO_JWT_SIGNING_KEY"]
            ?? builder.Configuration["SECRET_KEY"];
    })
    .Validate(
        options => !string.IsNullOrWhiteSpace(options.SigningKey),
        "Django JWT signing key or secret key is not configured."
    )
    .ValidateOnStart();

builder.Services.AddSingleton<DjangoJwtValidator>();
builder.Services.AddScoped<IDecisionAccessService, JwtDecisionAccessService>();
builder.Services.AddScoped<DecisionExportService>();

var storage = builder.Configuration["DECISION_SERVICE_STORAGE"] ?? "in-memory";
var usePostgres = string.Equals(storage, "postgres", StringComparison.OrdinalIgnoreCase);
var connectionString = builder.Configuration.GetConnectionString("DecisionDb")
    ?? builder.Configuration["DECISION_DB_CONNECTION_STRING"];

if (usePostgres && string.IsNullOrWhiteSpace(connectionString))
{
    throw new InvalidOperationException(
        "Decision service Postgres storage requires ConnectionStrings:DecisionDb.");
}

if (!string.IsNullOrWhiteSpace(connectionString))
{
    var dataSource = NpgsqlDataSource.Create(connectionString);
    builder.Services.AddSingleton(dataSource);
    builder.Services.AddHttpContextAccessor();
    builder.Services.AddScoped<TenantConnectionFactory>();

    if (usePostgres)
    {
        healthChecks.AddAsyncCheck("postgres", async ct =>
        {
            await using var command = dataSource.CreateCommand("SELECT 1");
            await command.ExecuteScalarAsync(ct);
            return HealthCheckResult.Healthy();
        }, tags: ["ready"], timeout: TimeSpan.FromSeconds(3));
    }
    else
    {
        builder.Services.AddSingleton<
            IDecisionUserDisplayNameLookup, PostgresDecisionUserDisplayNameLookup>();
    }
}

if (usePostgres)
{
    builder.Services.AddScoped<PostgresDecisionRelationshipRepository>();
    builder.Services.AddScoped<DecisionRelationshipService>();
    builder.Services.AddScoped<IDecisionConnectionsOperations>(service =>
        service.GetRequiredService<DecisionRelationshipService>());
    builder.Services.AddScoped<IDecisionRepository, PostgresDecisionRepository>();
    builder.Services.AddScoped<IDecisionExportRepository, PostgresDecisionExportRepository>();
}
else
{
    builder.Services.AddSingleton<IDecisionRepository, InMemoryDecisionRepository>();
    builder.Services.AddSingleton<IDecisionExportRepository>(service =>
    new InMemoryDecisionExportRepository(
        (InMemoryDecisionRepository)service.GetRequiredService<IDecisionRepository>(),
        service.GetService<IDecisionUserDisplayNameLookup>()));
    builder.Services.AddSingleton<IDecisionConnectionsOperations>(service =>
        (IDecisionConnectionsOperations)service.GetRequiredService<IDecisionRepository>());
}
var app = builder.Build();
app.MapHealthChecks("/health", new HealthCheckOptions { Predicate = _ => false });
app.MapHealthChecks("/ready", new HealthCheckOptions { Predicate = check => check.Tags.Contains("ready") });
app.MapControllers();

app.Run();

public partial class Program;
