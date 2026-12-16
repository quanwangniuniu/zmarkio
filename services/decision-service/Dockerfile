FROM mcr.microsoft.com/dotnet/sdk:10.0 AS build
WORKDIR /src

COPY DecisionService.csproj ./
RUN dotnet restore

COPY . ./
RUN dotnet publish DecisionService.csproj -c Release -o /app/publish --no-restore

FROM mcr.microsoft.com/dotnet/aspnet:10.0 AS runtime
WORKDIR /app

RUN for attempt in 1 2 3; do \
        apt-get update && break; \
        [ "$attempt" -lt 3 ] || exit 1; \
        rm -rf /var/lib/apt/lists/*; \
        sleep "$attempt"; \
    done \
    && apt-get install -y --no-install-recommends curl \
    && rm -rf /var/lib/apt/lists/*

ENV ASPNETCORE_URLS=http://+:8080
EXPOSE 8080

COPY --from=build /app/publish ./
ENTRYPOINT ["dotnet", "DecisionService.dll"]
