#include "i18n.h"
#include "mapio.h"
#include <QDateTime>
#include <QCryptographicHash>
#include <QLockFile>
#include <memory>
#include <vector>
#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QRegularExpression>
#include <QSaveFile>
#include <QSet>
#include <QTemporaryFile>
#include <QUuid>
#include <cmath>
#include <cstring>
#include <limits>
#include <stdexcept>

namespace {
[[noreturn]] void fail(const QString &text) { throw std::runtime_error(text.toUtf8().constData()); }
QByteArray readFile(const QString &path, qint64 limit) {
    if (QFileInfo::exists(path) && !QFileInfo(path).isFile()) fail(I18n::text("일반 파일만 읽을 수 있습니다: %1").arg(path));
    QFile file(path);
    if (!file.open(QIODevice::ReadOnly)) fail(QString(I18n::text("파일을 열 수 없습니다: %1\n%2")).arg(path, file.errorString()));
    if (file.size() > limit) fail(QString(I18n::text("파일 크기 제한을 초과했습니다: %1")).arg(path));
    QByteArray bytes; bytes.reserve(qMin(file.size(), limit));
    while (!file.atEnd()) {
        const auto block = file.read(qMin(qint64(256 * 1024), limit - bytes.size() + 1));
        if (file.error() != QFileDevice::NoError) fail(file.errorString());
        bytes.append(block);
        if (bytes.size() > limit) fail(QString(I18n::text("파일 크기 제한을 초과했습니다: %1")).arg(path));
    }
    return bytes;
}
QByteArray fileHash(const QString &path, qint64 limit) {
    if (path.isEmpty() || !QFileInfo::exists(path)) return {};
    if (!QFileInfo(path).isFile()) fail(I18n::text("일반 파일만 읽을 수 있습니다: %1").arg(path));
    QFile file(path);
    if (!file.open(QIODevice::ReadOnly)) fail(QString(I18n::text("파일을 열 수 없습니다: %1\n%2")).arg(path, file.errorString()));
    // A replacement too large to be a supported map cannot match our snapshot.
    if (file.size() > limit) return QByteArray("oversize");
    QCryptographicHash hash(QCryptographicHash::Sha256);
    qint64 count = 0;
    while (!file.atEnd()) {
        const auto bytes = file.read(qMin(qint64(256 * 1024), limit - count + 1));
        if (file.error() != QFileDevice::NoError) fail(QString(I18n::text("파일을 열 수 없습니다: %1\n%2")).arg(path, file.errorString()));
        count += bytes.size();
        if (count > limit) return QByteArray("oversize");
        hash.addData(bytes);
    }
    return hash.result();
}
QByteArray pgmHeader(const QImage &image) {
    return "P5\n# Mapwright map editor\n" + QByteArray::number(image.width()) + " " + QByteArray::number(image.height()) + "\n255\n";
}
void writeChunk(QSaveFile &file, QCryptographicHash &hash, const QByteArray &bytes) {
    if (file.write(bytes) != bytes.size()) fail(I18n::text("임시 파일 기록에 실패했습니다. 기존 지도는 변경되지 않았습니다."));
    hash.addData(bytes);
}
QByteArray writePgm(QSaveFile &file, const QImage &image) {
    if (image.isNull() || image.format() != QImage::Format_Grayscale8 || qint64(image.width()) * image.height() > MapIO::MaxPixels)
        fail(I18n::text("유효한 8-bit 지도 이미지가 없습니다."));
    QCryptographicHash hash(QCryptographicHash::Sha256); writeChunk(file, hash, pgmHeader(image));
    constexpr int blockSize = 256 * 1024;
    QByteArray block; block.reserve(blockSize);
    for (int y = 0; y < image.height(); ++y) {
        const auto *row = reinterpret_cast<const char *>(image.constScanLine(y)); int left = image.width();
        while (left > 0) {
            const auto count = qMin(qsizetype(left), blockSize - block.size());
            block.append(row, count); row += count; left -= int(count);
            if (block.size() == blockSize) { writeChunk(file, hash, block); block.clear(); }
        }
    }
    if (!block.isEmpty()) writeChunk(file, hash, block);
    return hash.result();
}
void restoreFile(const QString &source, const QString &target) {
    QFile input(source); QSaveFile output(target); output.setDirectWriteFallback(false);
    if (!input.open(QIODevice::ReadOnly) || !output.open(QIODevice::WriteOnly)) fail(I18n::text("저장 실패: %1\n%2").arg(target, output.errorString()));
    while (!input.atEnd()) {
        const auto bytes = input.read(256 * 1024);
        if (input.error() != QFileDevice::NoError || output.write(bytes) != bytes.size()) fail(I18n::text("저장 실패: %1\n%2").arg(target, output.errorString()));
    }
    if (!output.commit()) fail(I18n::text("저장 실패: %1\n%2").arg(target, output.errorString()));
}
bool space(char c) { return c == ' ' || c == '\n' || c == '\r' || c == '\t' || c == '\v' || c == '\f'; }
class Tokens {
public:
    explicit Tokens(const QByteArray &b) : bytes(b) {}
    void skip() {
        for (;;) {
            while (pos < bytes.size() && space(bytes[pos])) ++pos;
            if (pos == bytes.size()) fail(I18n::text("PGM 헤더 또는 픽셀 데이터가 잘렸습니다."));
            if (bytes[pos] != '#') break;
            while (pos < bytes.size() && bytes[pos] != '\n' && bytes[pos] != '\r') ++pos;
        }
    }
    QByteArray next() {
        skip();
        auto start = pos;
        while (pos < bytes.size() && !space(bytes[pos]) && bytes[pos] != '#') ++pos;
        return bytes.mid(start, pos - start);
    }
    int integer() {
        skip();
        int value = 0;
        bool overflow = false;
        const auto *data = bytes.constData();
        while (pos < bytes.size() && !space(data[pos]) && data[pos] != '#') {
            const char c = data[pos++];
            if (c < '0' || c > '9') fail(I18n::text("잘못된 PGM 정수입니다."));
            const int digit = c - '0';
            if (value > (std::numeric_limits<int>::max() - digit) / 10) overflow = true;
            if (!overflow) value = value * 10 + digit;
        }
        if (overflow) fail(I18n::text("PGM 정수 범위를 초과했습니다."));
        return value;
    }
    const QByteArray &bytes;
    qsizetype pos = 0;
};
QString absolute(const QString &path) { return QDir::cleanPath(QFileInfo(path).absoluteFilePath()); }
QString identity(const QString &path) {
    const QFileInfo info(path);
    if (info.exists()) return info.canonicalFilePath();
    const auto parent = info.dir().canonicalPath();
    return parent.isEmpty() ? absolute(path) : QDir(parent).filePath(info.fileName());
}
bool samePath(const QString &a, const QString &b) {
#ifdef Q_OS_WIN
    return identity(a).compare(identity(b), Qt::CaseInsensitive) == 0;
#else
    return identity(a) == identity(b);
#endif
}
void atomicWrite(const QString &path, const QByteArray &bytes) {
    QSaveFile out(path);
    out.setDirectWriteFallback(false);
    if (!out.open(QIODevice::WriteOnly) || out.write(bytes) != bytes.size() || !out.commit())
        fail(QString(I18n::text("저장 실패: %1\n%2")).arg(path, out.errorString()));
}
QString backup(const QString &yaml, const QString &pgm) {
    if (!QFile::exists(yaml) && !QFile::exists(pgm)) return {};
    const auto stamp = QDateTime::currentDateTimeUtc().toString("yyyyMMdd-HHmmss-zzz") + "-" + QUuid::createUuid().toString(QUuid::Id128).left(8);
    auto dir = QFileInfo(yaml).dir().filePath(".mapwright-backups/" + QFileInfo(yaml).completeBaseName() + "-" + stamp);
    if (!QDir().mkpath(dir)) fail(I18n::text("백업 폴더를 만들 수 없습니다: ") + dir);
    // Fixed, distinct names also work when the original pair lives in different folders.
    for (const auto &entry : {qMakePair(yaml, QString("original.yaml")), qMakePair(pgm, QString("original.pgm"))}) {
        if (QFile::exists(entry.first) && !QFile::copy(entry.first, QDir(dir).filePath(entry.second)))
            fail(I18n::text("기존 파일을 백업할 수 없어 저장을 중단했습니다: ") + entry.first);
    }
    atomicWrite(QDir(dir).filePath("paths.txt"), (yaml + "\n" + pgm + "\n").toUtf8());
    return dir;
}
void preflight(const QString &path) {
    const QFileInfo info(path);
    if (info.isSymLink()) fail(I18n::text("심볼릭 링크에는 덮어쓸 수 없습니다. 다른 이름으로 저장하세요: ") + path);
    if (info.exists() && (!info.isFile() || !info.isWritable())) fail(I18n::text("쓰기 가능한 일반 파일이 아닙니다: ") + path);
    QTemporaryFile probe(info.dir().filePath(".mapwright-write-XXXXXX"));
    if (!probe.open()) fail(I18n::text("폴더에 쓸 수 없습니다: ") + info.absolutePath());
}

constexpr auto ZonesKey = "map_editor_zones";
constexpr qsizetype MaxYamlBytes = 1024 * 1024;

QList<MapIO::Zone> readZones(const YAML::Node &data) {
    if (!data) return {};
    const auto invalid = [] { fail(I18n::text("커스텀 영역 형식이 올바르지 않습니다.")); };
    if (!data.IsMap() || data["version"].as<int>(0) != 1) invalid();
    const auto entries = data["zones"];
    if (!entries.IsSequence() || entries.size() > MapIO::MaxZones) invalid();
    QList<MapIO::Zone> zones;
    for (const auto &entry : entries) {
        if (!entry.IsMap() || !entry["id"].IsScalar() || !entry["name"].IsScalar()) invalid();
        MapIO::Zone zone{
            QString::fromStdString(entry["id"].as<std::string>()),
            QString::fromStdString(entry["name"].as<std::string>()),
            {}
        };
        const auto points = entry["points"];
        if (!points.IsSequence() || points.size() < 3 || points.size() > MapIO::MaxZonePoints) invalid();
        for (const auto &point : points) {
            if (!point.IsSequence() || point.size() != 2) invalid();
            zone.points.emplaceBack(point[0].as<double>(), point[1].as<double>());
        }
        zones.append(std::move(zone));
    }
    const auto error = MapIO::validateZones(zones);
    if (!error.isEmpty()) fail(error);
    return zones;
}

YAML::Node encodeZones(const QList<MapIO::Zone> &zones) {
    YAML::Node data(YAML::NodeType::Map), entries(YAML::NodeType::Sequence);
    data["version"] = 1;
    for (const auto &zone : zones) {
        YAML::Node entry(YAML::NodeType::Map), points(YAML::NodeType::Sequence);
        entry["id"] = zone.id.toUtf8().toStdString();
        entry["name"] = zone.name.toUtf8().toStdString();
        // YAML 1.2 readers must keep labels such as "true" or "007" as strings.
        entry["id"].SetTag("tag:yaml.org,2002:str");
        entry["name"].SetTag("tag:yaml.org,2002:str");
        for (const auto &point : zone.points) {
            YAML::Node xy(YAML::NodeType::Sequence);
            xy.push_back(point.x()); xy.push_back(point.y());
            xy.SetStyle(YAML::EmitterStyle::Flow);
            points.push_back(xy);
        }
        entry["points"] = points;
        entries.push_back(entry);
    }
    data["zones"] = entries;
    return data;
}
}

namespace MapIO {
bool sameFilePath(const QString &first, const QString &second) { return samePath(first, second); }
bool Metadata::operator==(const Metadata &b) const {
    return resolution == b.resolution && x == b.x && y == b.y && yaw == b.yaw && negate == b.negate && occupied == b.occupied && free == b.free && mode == b.mode && zones == b.zones;
}
QString validateZones(const QList<Zone> &zones) {
    static const QRegularExpression idPattern(QStringLiteral("\\A[A-Za-z0-9_-]{1,64}\\z"));
    const auto invalid = [] { return I18n::text("커스텀 영역 형식이 올바르지 않습니다."); };
    if (zones.size() > MaxZones) return invalid();
    QSet<QString> ids;
    for (const auto &zone : zones) {
        if (!idPattern.match(zone.id).hasMatch() || ids.contains(zone.id) ||
            zone.name.trimmed().isEmpty() || zone.name.size() > MaxZoneNameLength ||
            zone.points.size() < 3 || zone.points.size() > MaxZonePoints) return invalid();
        ids.insert(zone.id);
        for (const auto &point : zone.points) {
            if (!std::isfinite(point.x()) || !std::isfinite(point.y()) ||
                std::abs(point.x()) > 1e9 || std::abs(point.y()) > 1e9) return invalid();
        }
    }
    return {};
}
QString validate(const Metadata &m, bool allowRaw) {
    if (!std::isfinite(m.resolution) || m.resolution <= 0) return I18n::text("resolution은 0보다 큰 유한한 값이어야 합니다.");
    if (!std::isfinite(m.x) || !std::isfinite(m.y) || !std::isfinite(m.yaw)) return I18n::text("origin 값은 유한한 숫자여야 합니다.");
    if (m.negate != 0 && m.negate != 1) return I18n::text("negate는 0 또는 1이어야 합니다.");
    if (allowRaw && m.mode == "raw") return {};
    if (!std::isfinite(m.free) || !std::isfinite(m.occupied) || m.free <= 0 || m.occupied >= 1 || m.free >= m.occupied)
        return I18n::text("임계값은 0 < free_thresh < occupied_thresh < 1이어야 합니다.");
    bool hasUnknown = false;
    for (int v = 1; v < 255; ++v) {
        const auto p = probability(v, m);
        if (p >= m.free && p <= m.occupied) { hasUnknown = true; break; }
    }
    if (!hasUnknown) return I18n::text("두 임계값 사이에 회색 픽셀을 표현할 공간이 없습니다. 간격을 넓히세요.");
    if (m.mode != "trinary" && !(allowRaw && m.mode == "raw")) return I18n::text("원본 지도는 trinary 모드만 지원합니다. raw 마스크는 원본 지도를 연 뒤 '마스크 열기'를 사용하세요.");
    return {};
}
QImage readPgm(const QString &path, QByteArray *fingerprint) {
    const auto bytes = readFile(path, MaxPixels * 12 + 1024 * 1024);
    if (fingerprint) *fingerprint = QCryptographicHash::hash(bytes, QCryptographicHash::Sha256);
    Tokens tokens(bytes);
    const auto magic = tokens.next();
    if (magic != "P2" && magic != "P5") fail(I18n::text("P2 또는 P5 PGM 파일이 아닙니다."));
    int w = tokens.integer(), h = tokens.integer(), max = tokens.integer();
    if (w <= 0 || h <= 0 || qint64(w) * h > MaxPixels) fail(I18n::text("잘못된 지도 크기입니다. 최대 32 Mi 픽셀까지 지원합니다."));
    if (max < 1 || max > 65535) fail(I18n::text("PGM Maxval 범위는 1~65535입니다."));
    // Reject high depth instead of silently reducing map values on an unedited save.
    if (max != 255) fail(I18n::text("무손실 지도 편집을 위해 Maxval 255인 8-bit PGM만 지원합니다. 먼저 8-bit로 변환하세요."));
    QImage image(w, h, QImage::Format_Grayscale8);
    if (image.isNull()) fail(I18n::text("지도 메모리를 할당할 수 없습니다."));
    if (magic == "P5") {
        if (tokens.pos >= bytes.size() || !space(bytes[tokens.pos])) fail(I18n::text("PGM 바이너리 구분자가 없습니다."));
        // Consume only the delimiter: a first pixel of 10, 32, or 35 is image data.
        const char delim = bytes[tokens.pos++];
        if (delim == '\r' && tokens.pos < bytes.size() && bytes[tokens.pos] == '\n' && bytes.size() - tokens.pos == qint64(w) * h + 1) ++tokens.pos;
        if (bytes.size() - tokens.pos != qint64(w) * h) fail(I18n::text("PGM 픽셀 수가 크기와 다릅니다. 잘린 파일 또는 다중 이미지입니다."));
        for (int y = 0; y < h; ++y) std::memcpy(image.scanLine(y), bytes.constData() + tokens.pos + qint64(y) * w, size_t(w));
    } else {
        for (int y = 0; y < h; ++y) {
            auto *row = image.scanLine(y);
            for (int x = 0; x < w; ++x) {
                int v = tokens.integer();
                if (v > max) fail(I18n::text("PGM 픽셀 값이 Maxval보다 큽니다."));
                row[x] = uchar(v);
            }
        }
        while (tokens.pos < bytes.size()) {
            if (space(bytes[tokens.pos])) ++tokens.pos;
            else if (bytes[tokens.pos] == '#') { while (tokens.pos < bytes.size() && bytes[tokens.pos] != '\n') ++tokens.pos; }
            else fail(I18n::text("PGM 뒤에 추가 픽셀 데이터가 있습니다."));
        }
    }
    return image;
}
QByteArray encodePgm(const QImage &image) {
    if (image.isNull() || image.format() != QImage::Format_Grayscale8 || qint64(image.width()) * image.height() > MaxPixels)
        fail(I18n::text("유효한 8-bit 지도 이미지가 없습니다."));
    QByteArray data = pgmHeader(image);
    data.reserve(data.size() + image.width() * image.height());
    for (int y = 0; y < image.height(); ++y) data.append(reinterpret_cast<const char *>(image.constScanLine(y)), image.width());
    return data;
}
Map load(const QString &path, bool allowRaw) {
    Map map;
    QString yamlPath;
    const QFileInfo info(path);
    const auto ext = info.suffix().toLower();
    if (ext == "yaml" || ext == "yml") yamlPath = absolute(path);
    else if (ext == "pgm") {
        const auto stem = info.dir().filePath(info.completeBaseName());
        if (QFile::exists(stem + ".yaml")) yamlPath = absolute(stem + ".yaml");
        else if (QFile::exists(stem + ".yml")) yamlPath = absolute(stem + ".yml");
        else {
            map.imagePath = absolute(path);
            map.yamlPath = absolute(stem + ".yaml");
            map.image = readPgm(map.imagePath, &map.disk.image);
            map.disk.captured = true;
            map.extra = YAML::Node(YAML::NodeType::Map);
            return map;
        }
    } else fail(I18n::text(".yaml, .yml 또는 .pgm 파일을 선택하세요."));
    try {
        const auto yamlBytes = readFile(yamlPath, MaxYamlBytes);
        map.disk.yaml = QCryptographicHash::hash(yamlBytes, QCryptographicHash::Sha256);
        map.extra = YAML::Load(yamlBytes.toStdString());
        if (!map.extra.IsMap()) fail(I18n::text("YAML 최상위는 매핑이어야 합니다."));
        const auto &root = map.extra;
        auto image = QString::fromStdString(root["image"].as<std::string>());
        if (image.isEmpty()) fail(I18n::text("YAML image 경로가 비어 있습니다."));
        image = QDir::fromNativeSeparators(image);
        if (image.startsWith("~/")) image = QDir::home().filePath(image.mid(2));
        map.imagePath = absolute(QDir(QFileInfo(yamlPath).absolutePath()).absoluteFilePath(image));
        if (QFileInfo(map.imagePath).suffix().compare("pgm", Qt::CaseInsensitive) != 0) fail(I18n::text("YAML image는 .pgm 파일을 가리켜야 합니다."));
        if (ext == "pgm" && !samePath(map.imagePath, path)) fail(I18n::text("같은 이름의 YAML이 다른 PGM을 가리킵니다. 올바른 YAML을 직접 열어 주세요."));
        map.meta.resolution = root["resolution"].as<double>();
        const auto origin = root["origin"];
        if (!origin.IsSequence() || origin.size() != 3) fail(I18n::text("origin은 [x, y, yaw] 세 값이어야 합니다."));
        map.meta.x = origin[0].as<double>(); map.meta.y = origin[1].as<double>(); map.meta.yaw = origin[2].as<double>();
        map.meta.free = root["free_thresh"].as<double>(); map.meta.occupied = root["occupied_thresh"].as<double>();
        const auto neg = root["negate"].as<std::string>();
        if (neg == "true" || neg == "True" || neg == "TRUE") map.meta.negate = 1;
        else if (neg == "false" || neg == "False" || neg == "FALSE") map.meta.negate = 0;
        else map.meta.negate = root["negate"].as<int>();
        if (root["mode"]) map.meta.mode = QString::fromStdString(root["mode"].as<std::string>());
        if (!allowRaw) map.meta.zones = readZones(root[ZonesKey]);
        const auto error = validate(map.meta, allowRaw);
        if (!error.isEmpty()) fail(error);
        map.extra.remove(ZonesKey);
        map.image = readPgm(map.imagePath, &map.disk.image); map.disk.captured = true;
        map.yamlPath = yamlPath;
        map.hasYaml = true;
    } catch (const YAML::Exception &e) { fail(QString(I18n::text("YAML 형식 오류: %1")).arg(QString::fromUtf8(e.what()))); }
    return map;
}
QByteArray encodeYaml(const Map &map, const QString &relativeImage, bool allowRaw) {
    const auto error = validate(map.meta, allowRaw);
    if (!error.isEmpty()) fail(error);
    auto root = map.extra.IsMap() ? YAML::Clone(map.extra) : YAML::Node(YAML::NodeType::Map);
    root["image"] = relativeImage.toUtf8().toStdString();
    root["resolution"] = map.meta.resolution;
    YAML::Node origin(YAML::NodeType::Sequence);
    origin.push_back(map.meta.x); origin.push_back(map.meta.y); origin.push_back(map.meta.yaw);
    origin.SetStyle(YAML::EmitterStyle::Flow);
    root["origin"] = origin;
    root["negate"] = map.meta.negate; root["free_thresh"] = map.meta.free; root["occupied_thresh"] = map.meta.occupied;
    root["mode"] = map.meta.mode.toStdString();
    root.remove(ZonesKey);
    if (!allowRaw && !map.meta.zones.isEmpty()) {
        const auto zoneError = validateZones(map.meta.zones);
        if (!zoneError.isEmpty()) fail(zoneError);
        root[ZonesKey] = encodeZones(map.meta.zones);
    }
    YAML::Emitter out;
    out.SetDoublePrecision(std::numeric_limits<double>::max_digits10);
    out << root;
    if (!out.good()) fail(I18n::text("YAML 직렬화 실패"));
    const QByteArray encoded = QByteArray(out.c_str()) + "\n";
    if (encoded.size() > MaxYamlBytes) fail(I18n::text("YAML 파일은 1 MiB 이하여야 합니다."));
    return encoded;
}
DiskSnapshot fingerprint(const QString &yamlPath, const QString &imagePath) {
    return {fileHash(yamlPath, MaxYamlBytes), fileHash(imagePath, MaxPixels * 12 + 1024 * 1024), true};
}
SaveResult savePair(const Map &map, const QString &yamlFile, const QString &imageFile, bool allowRaw, const DiskSnapshot &expected) {
    const auto yamlPath = absolute(yamlFile);
    const QFileInfo yamlInfo(yamlPath);
    const auto suffix = yamlInfo.suffix().toLower();
    if (suffix != "yaml" && suffix != "yml") fail(I18n::text("저장할 YAML 파일명은 .yaml 또는 .yml로 끝나야 합니다."));
    const auto imagePath = imageFile.isEmpty() ? yamlInfo.dir().filePath(yamlInfo.completeBaseName() + ".pgm") : absolute(imageFile);
    if (QFileInfo(imagePath).suffix().compare("pgm", Qt::CaseInsensitive) != 0 || samePath(yamlPath, imagePath)) fail(I18n::text("PGM과 YAML은 서로 다른 경로여야 합니다."));
    preflight(yamlPath); preflight(imagePath);
    QStringList targets{identity(yamlPath), identity(imagePath)}; targets.sort(Qt::CaseInsensitive);
    std::vector<std::unique_ptr<QLockFile>> locks;
    for (const auto &target : targets) {
        auto lock = std::make_unique<QLockFile>(target + ".mapwright.lock"); lock->setStaleLockTime(0);
        if (!lock->tryLock(0)) {
            if (lock->error() == QLockFile::LockFailedError)
                fail(I18n::text("다른 Map Editor에서 이 파일을 저장 중입니다. 잠시 후 다시 저장하세요."));
            fail(I18n::text("저장 잠금 파일을 만들 수 없습니다. 폴더 권한과 디스크 공간을 확인하세요: %1").arg(target));
        }
        locks.push_back(std::move(lock));
    }
    if (expected.captured && fingerprint(yamlPath, imagePath) != expected)
        fail(I18n::text("열어 둔 지도 파일이 외부에서 변경되었거나 삭제되었습니다. 다시 열거나 다른 이름으로 저장하세요."));
    const auto yamlBytes = encodeYaml(map, QDir::fromNativeSeparators(yamlInfo.dir().relativeFilePath(imagePath)), allowRaw);
    // Prepare both files before touching either target.
    QSaveFile pgm(imagePath), yaml(yamlPath);
    pgm.setDirectWriteFallback(false); yaml.setDirectWriteFallback(false);
    if (!pgm.open(QIODevice::WriteOnly) || !yaml.open(QIODevice::WriteOnly))
        fail(I18n::text("임시 파일 기록에 실패했습니다. 기존 지도는 변경되지 않았습니다."));
    const auto imageHash = writePgm(pgm, map.image);
    if (yaml.write(yamlBytes) != yamlBytes.size()) fail(I18n::text("임시 파일 기록에 실패했습니다. 기존 지도는 변경되지 않았습니다."));
    const auto backupDir = backup(yamlPath, imagePath);
    const bool imageExisted = QFile::exists(imagePath);
    if (!pgm.commit()) fail(I18n::text("PGM 저장에 실패했습니다. 기존 지도는 변경되지 않았습니다."));
    if (!yaml.commit()) {
        try {
            if (imageExisted) restoreFile(QDir(backupDir).filePath("original.pgm"), imagePath);
            else if (!QFile::remove(imagePath)) fail(I18n::text("새 PGM 삭제 실패"));
        } catch (const std::exception &) { fail(I18n::text("YAML 저장 및 PGM 복구에 실패했습니다. 백업에서 복원하세요: ") + backupDir); }
        fail(I18n::text("YAML 저장에 실패하여 PGM을 원상복구했습니다. 백업: ") + backupDir);
    }
    return {yamlPath, imagePath, backupDir, {QCryptographicHash::hash(yamlBytes, QCryptographicHash::Sha256), imageHash, true}};
}
double probability(int gray, const Metadata &m) { return m.negate ? gray / 255.0 : (255 - gray) / 255.0; }
int unknownGray(const Metadata &m) {
    if (probability(205, m) >= m.free && probability(205, m) <= m.occupied) return 205;
    const auto mid = (m.free + m.occupied) / 2;
    int best = 127; double distance = 2;
    for (int v = 1; v < 255; ++v) {
        auto p = probability(v, m);
        if (p >= m.free && p <= m.occupied && std::abs(p - mid) < distance) { best = v; distance = std::abs(p - mid); }
    }
    return best;
}
QImage trinary(const QImage &image, const Metadata &m) {
    if (image.isNull() || image.format() != QImage::Format_Grayscale8) fail(I18n::text("유효한 8-bit 지도 이미지가 없습니다."));
    QImage result(image.size(), QImage::Format_Grayscale8);
    if (result.isNull()) fail(I18n::text("지도 메모리를 할당할 수 없습니다."));
    const int free = m.negate ? 0 : 255, occupied = m.negate ? 255 : 0, unknown = unknownGray(m);
    uchar lookup[256];
    for (int value = 0; value < 256; ++value) {
        const auto p = probability(value, m); lookup[value] = uchar(p > m.occupied ? occupied : (p < m.free ? free : unknown));
    }
    for (int y = 0; y < image.height(); ++y) {
        const auto *source = image.constScanLine(y); auto *target = result.scanLine(y);
        for (int x = 0; x < image.width(); ++x) target[x] = lookup[source[x]];
    }
    return result;
}
QPointF pixelToWorld(QPointF p, int height, const Metadata &m) {
    const double a = p.x() * m.resolution, b = (height - p.y()) * m.resolution;
    return {m.x + a * std::cos(m.yaw) - b * std::sin(m.yaw), m.y + a * std::sin(m.yaw) + b * std::cos(m.yaw)};
}
QPointF worldToPixel(QPointF p, int height, const Metadata &m) {
    const auto d = p - QPointF(m.x, m.y);
    return {(d.x() * std::cos(m.yaw) + d.y() * std::sin(m.yaw)) / m.resolution,
            height - (-d.x() * std::sin(m.yaw) + d.y() * std::cos(m.yaw)) / m.resolution};
}
}
